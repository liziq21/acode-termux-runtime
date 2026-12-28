import { getTermuxPathForUri } from "./termuxRuntime";

export type ProjectFolder = {
  path: string;
  uri: string;
  pubspec: string | null;
  hasFlutterCreate: boolean;
  hasFlutterSdkMarkers: boolean;
  depth: number;
};

type FsEntry = {
  name?: string;
  url?: string;
  isDirectory?: boolean;
  isFile?: boolean;
  stat?: { name?: string; url?: string; isDirectory?: boolean; isFile?: boolean };
};
type FileSystem = (url: string) => Promise<{
  exists(): Promise<boolean>;
  readFile(encoding?: string): Promise<string | ArrayBuffer>;
  lsDir?(): Promise<FsEntry[]>;
}>;

const MAX_DEPTH = 5;
const MAX_DIRECTORIES = 500;
const MAX_PROJECTS = 100;
const MAX_ACTIVE_ANCESTORS = 12;
const SKIP_NAMES = new Set(["bin", "cache", "node_modules"]);
const CACHE_TTL_MS = 30_000;

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}
function dirname(path: string): string {
  const normalized = normalizePath(path);
  const index = normalized.lastIndexOf("/");
  return index > 0 ? normalized.slice(0,index) : "/";
}
function toFileUri(path: string): string {
  return "file://" + normalizePath(path).split("/").map((part,index)=>
    index===0 ? "" : encodeURIComponent(part)).join("/");
}

/** Maps an absolute Termux path into the URI tree granted to Acode. */
export function getUriForPathFromRoot(rootUri:string,rootPath:string,targetPath:string):string {
  const root=normalizePath(rootPath), target=normalizePath(targetPath);
  if(target!==root&&!target.startsWith(root.replace(/\/$/,"")+"/"))return "";
  if(rootUri.startsWith("content://com.termux.documents/")){
    try{
      const parsed=new URL(rootUri);
      const marker="/tree/",index=parsed.pathname.indexOf(marker);
      if(index<0)return "";
      const treePart=parsed.pathname.slice(index+marker.length);
      const separator=treePart.indexOf("::");
      const encodedTreeRoot=separator>=0?treePart.slice(0,separator):treePart;
      parsed.pathname=marker+encodedTreeRoot+"::"+encodeURIComponent(target);
      parsed.search="";parsed.hash="";
      return parsed.toString();
    }catch{return "";}
  }
  try{
    const parsed=new URL(rootUri);
    const relative=target===root?"":target.slice(root.replace(/\/$/,"").length).replace(/^\//,"");
    const base=parsed.pathname.split("/").filter(Boolean);
    parsed.pathname="/"+[...base,...relative.split("/").filter(Boolean).map(encodeURIComponent)].join("/");
    parsed.search="";parsed.hash="";
    return parsed.toString();
  }catch{return "";}
}

function parentAccessUri(uri:string,path:string):string {
  const parent=dirname(path);
  if(uri.startsWith("content://com.termux.documents/")){
    try{
      const parsed=new URL(uri);
      const marker="/tree/",index=parsed.pathname.indexOf(marker);
      if(index<0)return "";
      const treePart=parsed.pathname.slice(index+marker.length);
      const separator=treePart.indexOf("::");
      const treeRoot=decodeURIComponent(separator>=0?treePart.slice(0,separator):treePart);
      return getUriForPathFromRoot(uri,treeRoot,parent);
    }catch{return "";}
  }
  try{
    const parsed=new URL(uri);
    parsed.pathname=dirname(decodeURIComponent(parsed.pathname)).split("/").map((part,index)=>
      index===0?"":encodeURIComponent(part)).join("/");
    parsed.search="";parsed.hash="";
    return parsed.toString();
  }catch{return toFileUri(parent);}
}

function isWithin(path:string,parent:string):boolean {
  return path===parent||path.startsWith(parent.replace(/\/$/,"")+"/");
}
function getRoots(activeUri:string,addedFolders:Array<{url:string}>):Array<{path:string;uri:string}> {
  const roots=new Map<string,{path:string;uri:string}>();
  const folders=addedFolders.map(folder=>({path:getTermuxPathForUri(folder.url),uri:folder.url}))
    .filter((item):item is {path:string;uri:string}=>!!item.path);
  const activePath=getTermuxPathForUri(activeUri);
  const covered=!!activePath&&folders.some(folder=>isWithin(activePath,folder.path));
  if(activePath&&!covered){
    let path=dirname(activePath);
    let uri=parentAccessUri(activeUri,activePath);
    for(let depth=0;depth<MAX_ACTIVE_ANCESTORS&&uri;depth++){
      roots.set(path,{path,uri});
      const parent=dirname(path);
      if(parent===path||parent==="/")break;
      uri=parentAccessUri(uri,path);
      path=parent;
    }
  }
  for(const folder of folders)roots.set(normalizePath(folder.path),{path:normalizePath(folder.path),uri:folder.uri});
  return [...roots.values()].filter(root=>!!root.uri);
}

function entryName(entry:FsEntry):string|null {
  if(entry.name)return entry.name;
  if(entry.stat?.name)return entry.stat.name;
  const path=getTermuxPathForUri(entry.url??"");
  if(path)return path.split("/").filter(Boolean).pop()??null;
  if(entry.url){
    try{
      const pathname=decodeURIComponent(new URL(entry.url).pathname);
      const docPath=pathname.includes("::")?pathname.slice(pathname.lastIndexOf("::")+2):pathname;
      return docPath.split("/").filter(Boolean).pop()??null;
    }catch{/* ignore malformed provider URL */}
  }
  return null;
}
function isDirectory(entry:FsEntry):boolean {
  return entry.isDirectory===true||entry.stat?.isDirectory===true;
}
function shouldSkipDirectory(name:string):boolean {
  return name.startsWith(".")||SKIP_NAMES.has(name);
}
async function hasFile(fs:FileSystem,accessRootUri:string,accessRootPath:string,targetPath:string):Promise<boolean>{
  const target=getUriForPathFromRoot(accessRootUri,accessRootPath,normalizePath(targetPath));
  if(!target)return false;
  try{return await(await fs(target)).exists();}catch{return false;}
}

/** Bounded scan; preserves Acode's granted SAF URIs and reports aggregate diagnostics only. */
export async function discoverProjects(
  fs:FileSystem,
  activeUri:string,
  addedFolders:Array<{url:string}>,
  log:(message:string,details?:Record<string,unknown>)=>void,
):Promise<ProjectFolder[]>{
  const roots=getRoots(activeUri,addedFolders);
  // Keep the original granted tree URI for metadata probes. Acode child entry URLs
  // are used for lsDir(), but may not be valid tree URIs for constructing sibling files.
  const queue=roots.map(root=>({...root,accessUri:root.uri,accessPath:root.path,depth:1}));
  const visited=new Set<string>();
  const projects:ProjectFolder[]=[];
  let scanned=0,listed=0,listedEntries=0,emptyListings=0,listFailures=0,pubspecReadFailures=0,entriesWithoutNames=0;
  let pubspecProbeUriUnavailable=0,pubspecFilesFound=0,pubspecFilesEmpty=0;
  const failureSamples:string[]=[];

  while(queue.length&&scanned<MAX_DIRECTORIES&&projects.length<MAX_PROJECTS){
    const batch=queue.splice(0,8);
    const results=await Promise.all(batch.map(async item=>{
      const path=normalizePath(item.path);
      if(visited.has(path))return null;
      visited.add(path);scanned++;
      let pubspec:string|null=null;
      const pubspecUri=getUriForPathFromRoot(item.accessUri,item.accessPath,path+"/pubspec.yaml");
      if(!pubspecUri){
        pubspecProbeUriUnavailable++;
      }else{
        try{
          const file=await fs(pubspecUri);
          if(await file.exists()){
            pubspecFilesFound++;
            const value=await file.readFile("utf-8");
            pubspec=typeof value==="string"?value:new TextDecoder().decode(value);
            if(!pubspec.trim())pubspecFilesEmpty++;
          }
        }catch(error){
          pubspecReadFailures++;
          if(failureSamples.length<8)failureSamples.push(`pubspec ${path}: ${error instanceof Error?error.message:String(error)}`);
        }
      }
      const hasFlutterCreate=await hasFile(fs,item.accessUri,item.accessPath,path+"/flutter.create");
      const hasFlutterSdkMarkers=await hasFile(fs,item.accessUri,item.accessPath,path+"/bin/flutter")&&
        await hasFile(fs,item.accessUri,item.accessPath,path+"/bin/cache/dart-sdk");
      let entries:FsEntry[]=[];
      try{
        const directory=await fs(item.uri);
        if(typeof directory.lsDir!=="function")throw new Error("Acode fs object has no lsDir()");
        entries=await directory.lsDir();listed++;listedEntries+=entries.length;if(entries.length===0)emptyListings++;
      }catch(error){
        listFailures++;
        if(failureSamples.length<8)failureSamples.push(`lsDir ${path}: ${error instanceof Error?error.message:String(error)}`);
      }
      return {...item,path,pubspec,hasFlutterCreate,hasFlutterSdkMarkers,entries};
    }));

    for(const result of results){
      if(!result)continue;
      if(result.pubspec!==null||result.hasFlutterCreate||result.hasFlutterSdkMarkers){
        projects.push({path:result.path,uri:result.uri,pubspec:result.pubspec,
          hasFlutterCreate:result.hasFlutterCreate,hasFlutterSdkMarkers:result.hasFlutterSdkMarkers,depth:result.depth});
      }
      if(result.depth>=MAX_DEPTH)continue;
      for(const entry of result.entries){
        const name=entryName(entry);
        if(!name){entriesWithoutNames++;continue;}
        if(!isDirectory(entry)||shouldSkipDirectory(name))continue;
        if(name==="build"&&!(await hasFile(fs,result.accessUri,result.accessPath,result.path+"/build/pubspec.yaml")))continue;
        const childPath=getTermuxPathForUri(entry.url??"")??normalizePath(result.path+"/"+name);
        const childUri=entry.url??getUriForPathFromRoot(result.accessUri,result.accessPath,childPath);
        if(childUri&&!visited.has(childPath))queue.push({
          path:childPath,uri:childUri,accessUri:result.accessUri,accessPath:result.accessPath,depth:result.depth+1
        });
      }
    }
  }

  log("Workspace project scan completed",{
    roots:roots.map(root=>({path:root.path,uriScheme:(()=>{try{return new URL(root.uri).protocol;}catch{return "invalid";}})()})),
    scannedDirectories:scanned,listedDirectories:listed,listedEntries,emptyDirectoryListings:emptyListings,listFailures,pubspecReadFailures,entriesWithoutNames,
    pubspecProbeUriUnavailable,pubspecFilesFound,pubspecFilesEmpty,
    discoveredProjects:projects.length,
    projects:projects.map(project=>({path:project.path,depth:project.depth,hasPubspec:project.pubspec!==null,
      flutterCreate:project.hasFlutterCreate,flutterSdkMarkers:project.hasFlutterSdkMarkers})),
    truncated:queue.length>0,maxDepth:MAX_DEPTH,failureSamples,
  });
  return projects;
}

let cachedAt=0,cachedKey="",cachedProjects:ProjectFolder[]=[];
export function getCachedProjects(key:string):ProjectFolder[]|null{
  return key===cachedKey&&Date.now()-cachedAt<CACHE_TTL_MS?cachedProjects:null;
}
export function cacheProjects(key:string,projects:ProjectFolder[]):void{
  cachedKey=key;cachedAt=Date.now();cachedProjects=projects;
}
export function clearProjectDiscoveryCache():void{
  cachedAt=0;cachedKey="";cachedProjects=[];
}
