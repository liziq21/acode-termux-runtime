import { getTermuxPathForUri } from "./termuxRuntime";

export type ProjectFolder = {
  path: string;
  uri: string;
  pubspec: string | null;
  hasFlutterCreate: boolean;
  hasFlutterSdkMarkers: boolean;
  depth: number;
};

export type FsEntry = {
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
function isWithinPath(path: string, parent: string): boolean {
  const normalizedPath = normalizePath(path);
  const normalizedParent = normalizePath(parent);
  return normalizedPath === normalizedParent ||
    normalizedPath.startsWith(normalizedParent.replace(/\/$/, "") + "/");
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
export function getAccessibleTermuxRoots(activeUri:string,addedFolders:Array<{url:string}>):Array<{path:string;uri:string}> {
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

export function getEntryUrl(entry:FsEntry):string|null {
  return entry.url??entry.stat?.url??null;
}
export function getEntryName(entry:FsEntry):string|null {
  if(entry.name)return entry.name;
  if(entry.stat?.name)return entry.stat.name;
  const path=getTermuxPathForUri(getEntryUrl(entry)??"");
  if(path)return path.split("/").filter(Boolean).pop()??null;
  const url=getEntryUrl(entry);
  if(url){
    try{
      const pathname=decodeURIComponent(new URL(url).pathname);
      const docPath=pathname.includes("::")?pathname.slice(pathname.lastIndexOf("::")+2):pathname;
      return docPath.split("/").filter(Boolean).pop()??null;
    }catch{/* ignore malformed provider URL */}
  }
  return null;
}
function findEntry(entries:FsEntry[],name:string):FsEntry|undefined {
  return entries.find(entry=>getEntryName(entry)?.toLowerCase()===name.toLowerCase());
}
async function hasFlutterSdkMarkers(fs:FileSystem,rootPath:string,entries:FsEntry[]):Promise<boolean>{
  const expectedBinPath=normalizePath(rootPath+"/bin");
  const bin=findEntry(entries,"bin");
  const binUrl=bin&&isDirectoryEntry(bin)?getEntryUrl(bin):null;
  // Directory-entry URLs are provider-controlled metadata. Never follow a
  // sibling entry whose advertised URL resolves outside the directory being
  // inspected (or points at a different child with a forged display name).
  if(!binUrl||getTermuxPathForUri(binUrl)!==expectedBinPath)return false;
  try{
    const binEntries=await(await fs(binUrl)).lsDir?.()??[];
    const flutter=findEntry(binEntries,"flutter");
    const cache=findEntry(binEntries,"cache");
    const flutterUrl=flutter&&isFileEntry(flutter)?getEntryUrl(flutter):null;
    const cacheUrl=cache&&isDirectoryEntry(cache)?getEntryUrl(cache):null;
    if(!flutterUrl||getTermuxPathForUri(flutterUrl)!==normalizePath(expectedBinPath+"/flutter")||
        !cacheUrl||getTermuxPathForUri(cacheUrl)!==normalizePath(expectedBinPath+"/cache"))return false;
    const cacheEntries=await(await fs(cacheUrl)).lsDir?.()??[];
    const dartSdk=findEntry(cacheEntries,"dart-sdk");
    const dartSdkUrl=dartSdk&&isDirectoryEntry(dartSdk)?getEntryUrl(dartSdk):null;
    return !!dartSdkUrl&&getTermuxPathForUri(dartSdkUrl)===normalizePath(expectedBinPath+"/cache/dart-sdk");
  }catch{return false;}
}
export function isDirectoryEntry(entry:FsEntry):boolean {
  return entry.isDirectory===true||entry.stat?.isDirectory===true;
}
export function isFileEntry(entry:FsEntry):boolean {
  if(entry.isFile===true||entry.stat?.isFile===true)return true;
  return !isDirectoryEntry(entry);
}
function shouldSkipDirectory(name:string):boolean {
  return name.startsWith(".")||SKIP_NAMES.has(name);
}


/** Bounded scan; preserves Acode's granted SAF URIs and reports aggregate diagnostics only. */
export async function discoverProjects(
  fs:FileSystem,
  activeUri:string,
  addedFolders:Array<{url:string}>,
  log:(message:string,details?:Record<string,unknown>)=>void,
):Promise<ProjectFolder[]>{
  const roots=getAccessibleTermuxRoots(activeUri,addedFolders);
  // Use the exact child URLs returned by Acode for file metadata reads. Do not
  // synthesize sibling document URIs from a SAF tree URI.
  const queue=roots.map(root=>({...root,rootPath:normalizePath(root.path),depth:1}));
  const visited=new Set<string>();
  const scheduled=new Set(roots.map(root=>normalizePath(root.path)));
  const projects:ProjectFolder[]=[];
  let scanned=0,listed=0,listedEntries=0,emptyListings=0,listFailures=0,pubspecReadFailures=0,entriesWithoutNames=0;
  let pubspecEntriesFound=0,pubspecEntryUriMissing=0,pubspecFilesFound=0,pubspecFilesEmpty=0,pubspecReadSucceeded=0;
  let pubspecNameCandidates=0;
  let rootEntryNames:string[]=[];
  const failureSamples:string[]=[];

  while(queue.length&&scanned<MAX_DIRECTORIES&&projects.length<MAX_PROJECTS){
    const batch=queue.splice(0,Math.min(8,MAX_DIRECTORIES-scanned));
    const results=await Promise.all(batch.map(async item=>{
      const path=normalizePath(item.path);
      if(visited.has(path))return null;
      visited.add(path);scanned++;
      let entries:FsEntry[]=[];
      try{
        const directory=await fs(item.uri);
        if(typeof directory.lsDir!=="function")throw new Error("Acode fs object has no lsDir()");
        entries=await directory.lsDir();listed++;listedEntries+=entries.length;if(entries.length===0)emptyListings++;
        const names=entries.map(getEntryName).filter((name):name is string=>!!name);
        if(item.depth===1&&rootEntryNames.length===0)rootEntryNames=names.slice(0,80);
        pubspecNameCandidates+=names.filter(name=>name.toLowerCase().includes("pubspec")).length;
      }catch(error){
        listFailures++;
        if(failureSamples.length<8)failureSamples.push(`lsDir ${path}: ${error instanceof Error?error.message:String(error)}`);
      }

      let pubspec:string|null=null;
      const pubspecEntry=findEntry(entries,"pubspec.yaml");
      if(pubspecEntry&&isFileEntry(pubspecEntry)){
        pubspecEntriesFound++;
        const pubspecUri=getEntryUrl(pubspecEntry);
        if(!pubspecUri || getTermuxPathForUri(pubspecUri)!==normalizePath(path+"/pubspec.yaml") ||
            !isWithinPath(getTermuxPathForUri(pubspecUri) ?? "/", item.rootPath)){
          pubspecEntryUriMissing++;
          if(failureSamples.length<8)failureSamples.push(`pubspec entry has no URL: ${path}/pubspec.yaml`);
        }else{
          try{
            // Read the exact file URL supplied by Acode's directory listing. exists()
            // is intentionally not used here: some SAF adapters report false for
            // synthesized document URIs even when the listed document is readable.
            const value=await(await fs(pubspecUri)).readFile("utf-8");
            pubspec=typeof value==="string"?value:new TextDecoder().decode(value);
            pubspecFilesFound++;pubspecReadSucceeded++;
            if(!pubspec.trim())pubspecFilesEmpty++;
          }catch(error){
            pubspecReadFailures++;
            if(failureSamples.length<8)failureSamples.push(`read listed pubspec ${path}: ${error instanceof Error?error.message:String(error)}`);
          }
        }
      }
      const flutterCreateEntry=findEntry(entries,"flutter.create");
       const hasFlutterCreate=!!flutterCreateEntry&&isFileEntry(flutterCreateEntry);
      const sdkMarkersFound=await hasFlutterSdkMarkers(fs,item.rootPath,entries);
      return {...item,path,pubspec,hasFlutterCreate,hasFlutterSdkMarkers:sdkMarkersFound,entries};
    }));

    for(const result of results){
      if(!result)continue;
      if((result.pubspec!==null||result.hasFlutterCreate||result.hasFlutterSdkMarkers)&&projects.length<MAX_PROJECTS){
        projects.push({path:result.path,uri:result.uri,pubspec:result.pubspec,
          hasFlutterCreate:result.hasFlutterCreate,hasFlutterSdkMarkers:result.hasFlutterSdkMarkers,depth:result.depth});
      }
      if(result.depth>=MAX_DEPTH)continue;
      for(const entry of result.entries){
        const name=getEntryName(entry);
        if(!name){entriesWithoutNames++;continue;}
        if(!isDirectoryEntry(entry)||shouldSkipDirectory(name))continue;
        const childUri=getEntryUrl(entry);
        if(!childUri)continue;
        const childPath=getTermuxPathForUri(childUri);
        const expectedChildPath=normalizePath(result.path+"/"+name);
        // Do not follow provider URLs that cannot be mapped back to the exact
        // advertised Termux child, or that escape the originally granted root.
        if(!childPath||normalizePath(childPath)!==expectedChildPath||
            !isWithinPath(childPath,result.rootPath))continue;
        // Skip generated build output, but preserve a real Pub package named "build".
        if(name==="build"){
          try{
            const childEntries=await(await fs(childUri)).lsDir?.()??[];
            const childPubspec=findEntry(childEntries,"pubspec.yaml");
            const pubspecUrl=childPubspec&&isFileEntry(childPubspec)?getEntryUrl(childPubspec):null;
            if(!pubspecUrl||getTermuxPathForUri(pubspecUrl)!==normalizePath(childPath+"/pubspec.yaml"))continue;
          }catch{continue;}
        }
        if(!visited.has(childPath)&&!scheduled.has(childPath)){
          scheduled.add(childPath);
          queue.push({path:childPath,uri:childUri,rootPath:result.rootPath,depth:result.depth+1});
        }
      }
    }
  }

  log("Workspace project scan completed",{
    scannerVersion:"0.1.67",activePath:getTermuxPathForUri(activeUri)||null,rootEntryNames,pubspecNameCandidates,
    roots:roots.map(root=>({path:root.path,uriScheme:(()=>{try{return new URL(root.uri).protocol;}catch{return "invalid";}})()})),
    scannedDirectories:scanned,listedDirectories:listed,listedEntries,emptyDirectoryListings:emptyListings,listFailures,pubspecReadFailures,entriesWithoutNames,
    pubspecEntriesFound,pubspecEntryUriMissing,pubspecFilesFound,pubspecFilesEmpty,pubspecReadSucceeded,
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
