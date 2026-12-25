export interface InstallerUpdateState {
  status:'idle'|'checking'|'available'|'not-available'|'downloading'|'downloaded'|'verifying'|'installing'|'error';
  currentVersion:string; enabled:boolean; isForcedUpgrade:false; autoUpdateEnabled?:boolean; canInstall:boolean; installReady:boolean;
  source:string; message:string; percent:number; latestVersion?:string|null; releaseNotes?:string;
  size?:number; transferred?:number; checkedAt?:string;
}
/** Additional methods on window.shineAI, independent of the removed hosted updater. */
export interface MobileRemoteDevice {
  deviceId: string;
  deviceName: string;
  pairedAt: string;
  lastSeenAt: string;
  online: boolean;
  transport: 'relay' | 'lan' | null;
}
export interface MobileRemotePairing {
  active: boolean;
  pairCode: string;
  expiresAt: number;
  pairUrl: string;
  qrDataUrl: string;
}
export interface MobileRemoteState {
  enabled: boolean;
  status: 'disabled' | 'connecting' | 'connected' | 'idle' | 'error';
  lastError: string;
  relayPreset: 'community' | 'custom';
  defaultCommunityRelayUrl: string;
  relayUrl: string;
  relayToken: string;
  hostId: string;
  hostName: string;
  keepAwake: boolean;
  keepAwakeActive: boolean;
  lanEnabled: boolean;
  lanPort: number;
  lanUrls: string[];
  devices: MobileRemoteDevice[];
  pairing: MobileRemotePairing | null;
  pendingApprovalsCount: number;
}
export interface MobileRemoteBridge {
  mobileRemote: {
    getState(): Promise<MobileRemoteState>;
    saveConfig(patch: Partial<Pick<MobileRemoteState, 'enabled' | 'relayPreset' | 'relayUrl' | 'relayToken' | 'hostName' | 'keepAwake' | 'lanEnabled' | 'lanPort'>>): Promise<{ success: boolean; error?: string; state: MobileRemoteState }>;
    testRelay(relayUrl?: string): Promise<{ ok: boolean; latencyMs?: number; authMode?: 'open' | 'token'; multiUser?: boolean; hostsOnline?: number; phonesOnline?: number; error?: string }>;
    startPairing(): Promise<{ success: boolean; error?: string; state: MobileRemoteState }>;
    cancelPairing(): Promise<{ success: boolean; state: MobileRemoteState }>;
    revokeDevice(deviceId: string): Promise<{ success: boolean; state: MobileRemoteState }>;
    revokeAllDevices(): Promise<{ success: boolean; state: MobileRemoteState }>;
    onChanged(callback: (state: MobileRemoteState) => void): () => void;
  };
}
export interface InstallerUpdateBridge {
  installerUpdate: {
    getState():Promise<InstallerUpdateState>;
    check():Promise<{success:boolean;error?:string;state:InstallerUpdateState}>;
    download():Promise<{success:boolean;error?:string;state:InstallerUpdateState}>;
    install():Promise<{success:boolean;error?:string;state:InstallerUpdateState}>;
    setAutoUpdate(enabled:boolean):Promise<{success:boolean;error?:string;state:InstallerUpdateState}>;
    onChanged(callback:(state:InstallerUpdateState)=>void):()=>void;
  };
}
export interface PerformanceSample {tag:'longtask'|'input-delay';durationMs:number;visibility:'visible'|'hidden'}
export interface ConversationCursor {timestamp:string;id:string}
export interface ConversationPageOptions {mode?:'raw'|'dialogue';limit?:number;recentToolLimit?:number;beforeTimestamp?:string;beforeId?:string}
export interface TurnToolOptions {startTimestamp?:string;startId?:string|null;endTimestamp?:string|null;endId?:string|null;afterTimestamp?:string;afterId?:string;limit?:number}
export interface TurnToolSummary {turnId:string;startTimestamp:string;startId:string|null;endTimestamp:string|null;endId:string|null;toolUseCount:number;totalToolRows:number;loadedToolRows:number}
/** Additions exposed by window.shineAI; message rows retain the existing conversation shape. */
export interface Performance113Bridge<TMessage> {
  performance:{report(sample:PerformanceSample):Promise<{recorded:boolean}>};
  session:{getConversationPaged(sessionId:string,options?:ConversationPageOptions):Promise<{messages:TMessage[];hasMore:boolean;oldestCursor?:ConversationCursor|null;turnToolSummaries?:TurnToolSummary[];error?:string}>;getConversationTurnTools(sessionId:string,options:TurnToolOptions):Promise<{messages:TMessage[];hasMore:boolean;nextCursor:ConversationCursor|null;error?:string}>};
}
export interface CollaborationSettings {
  maxDepth: number;
  maxActive: number;
  route: { providerId: string; model: string } | null;
}
export interface DevelopmentRuntimeInfo {
  version: string;
  release: string;
  edition: 'local-development';
  officialMembership: false;
  officialCloud: 'removed';
  electron: string;
  node: string;
  abi: string;
  userData: string;
  ports: { localAuth: null; meeting: null };
}
export interface AppearanceTextConfig {
  enabled:boolean; color:string|null; outlineWidth:number; outlineOpacity:number; outlineColor:string;
}
export interface AppearanceThemeConfig {
  strength:number; mask:number; transparency:number; blur:number; panelBlur:number; text:AppearanceTextConfig;
}
export interface AppearanceConfig {
  version:1; enabled:boolean; media:string|null; fit:'cover'|'contain'; positionX:number; positionY:number; motion:boolean;
  light: AppearanceThemeConfig;
  dark: AppearanceThemeConfig;
}
export interface AppearanceMedia {id:string;name:string;type:string;url:string;size:number}
export interface PetPersona {name:string;avatarType:'cat'|'dog'|'fox'|'owl'|'robot'|'custom';personality:'formal'|'casual'|'cute';petSpecies?:string;customAvatarId?:string|null}
export interface AppearanceResult {success:boolean;error?:string;canceled?:boolean;config?:AppearanceConfig;media?:AppearanceMedia|null}
export interface StartupConfig {version:1;enabled:boolean;frequency:'always'|'daily';theme:'system'|'light'|'dark';duration:'short'|'cinematic';music:'silent'|'preview'|'local';volume:number;audioId:string|null}
export interface RunningInput {id:string;revision:number;text:string;state:'dispatching'|'queued'|'submitted'|'sent'|'failed'|'interrupted'|'cancelled'|'restored'|'dismissed';transport:'unknown'|'native-api'|'sdk';createdAt:string;sentAt?:string;cancelledAt?:string;resolvedAt?:string;stoppedWhileQueued?:boolean;pendingDraftRestore?:boolean;error?:string;canCancel:boolean;cancelReason:'local_queue'|'cancelled'|'sent'|'handoff_unconfirmed'|'not_in_queue'}
export interface InputFlowState {sessionId:string;revision:number;requiredRevision:number;reviewedRevision:number;requestRevision:number;version:number;inputs:RunningInput[]}
export interface StartupResult {success:boolean;error?:string;canceled?:boolean;config?:StartupConfig;audio?:AppearanceMedia|null;previewUrl?:string;facts?:{version:string;profile:string;sandbox:string;platform:string}}
/** window.shineAI.registry.fetchLeaderboard accepts these optional refresh preferences. */
export interface SkillLeaderboardOptions {force?:boolean}
export interface SkillLeaderboardResult {
  success:boolean;data:Array<{source:string;skillId:string;name:string;installs?:number}>;
  fetchedAt:number|null;stale:boolean;error?:string;errorCode?:string;
}

/** Additional, narrow methods exposed on window.shineAI by the local 1.0.8 import. */
export interface Local108Result<T> {ok:boolean;data?:T;error?:string}
export interface WebLlmSite {id:string;name:string;url:string;host:string;enabled:boolean;isDefault?:boolean;status:string;source:string;maxChars?:number;overrides?:Record<string,string|null>}
export interface WebLlmSnapshot {enabled:boolean;riskAcknowledgedAt?:string;sites:WebLlmSite[];presets:Array<{id:string;name:string;url:string}>;sensitiveAllowlist:string[];browserAvailable:boolean}
export interface WebLlmBridge {
  list():Promise<WebLlmSnapshot>;
  saveSite(input:Partial<WebLlmSite>&{presetId?:string}):Promise<{ok:boolean;site?:WebLlmSite;snapshot?:WebLlmSnapshot;error?:string}>;
  deleteSite(siteId:string):Promise<{ok:boolean;snapshot?:WebLlmSnapshot;error?:string}>;
  setDefault(siteId:string):Promise<{ok:boolean;snapshot?:WebLlmSnapshot;error?:string}>;
  setEnabled(input:{enabled:boolean;riskAcknowledged?:boolean}):Promise<{ok:boolean;snapshot?:WebLlmSnapshot;error?:string}>;
  setSensitiveAllowlist(paths:string[]):Promise<{ok:boolean;snapshot?:WebLlmSnapshot;error?:string}>;
  test(siteId:string):Promise<{ok:boolean;error?:string}>;
  openLogin(siteId:string):Promise<{ok:boolean;error?:string}>;
  stopLoginWatch(siteId:string):Promise<{ok:boolean}>;
  pick(siteId:string,field:string):Promise<{ok:boolean;selector?:string;error?:string}>;
  refreshPresets():Promise<WebLlmSnapshot>;
  onProgress(callback:(event:Record<string,unknown>)=>void):()=>void;
}
export interface DailyBoardItem {id?:string;sessionId?:string;title:string;summary:string;status:'done'|'doing'|'wait';laneKey:string;laneName?:string}
export interface DailyBoardDay {date:string;hasSnapshot:boolean;items:DailyBoardItem[];lanes:Array<{key:string;name:string}>;generating:boolean;modelAssigned:boolean}
export interface DailyBoardBridge {
  getDay(date:string):Promise<Local108Result<DailyBoardDay>>;
  generate(date:string):Promise<Local108Result<{day:DailyBoardDay;run:{id:string;status:string}}>>;
  listRunDates(from:string,to:string):Promise<Local108Result<string[]>>;
  getSettings():Promise<Local108Result<Record<string,unknown>>>;
  setSettings(settings:Record<string,unknown>):Promise<Local108Result<Record<string,unknown>>>;
  getScheduleStatus():Promise<Local108Result<Record<string,unknown>>>;
  getChannelAvailability():Promise<Local108Result<Array<{channel:string;available:boolean;reason?:string}>>>;
  export(input:{date:string;format:'html'|'png'|'pdf';hideLocalPaths?:boolean}):Promise<Local108Result<{filePaths:string[]}>>;
  model(input?:{providerId:string;model:string}):Promise<{ok:boolean;providerId:string;model:string;fallbackProviderId:string;error?:string}>;
  editItem(input:Record<string,unknown>):Promise<Local108Result<DailyBoardDay>>;
  moveLane(input:Record<string,unknown>):Promise<Local108Result<DailyBoardDay>>;
  merge(input:Record<string,unknown>):Promise<Local108Result<DailyBoardDay>>;
  split(input:Record<string,unknown>):Promise<Local108Result<DailyBoardDay>>;
  addEntry(input:Record<string,unknown>):Promise<Local108Result<DailyBoardDay>>;
  updateEntry(input:Record<string,unknown>):Promise<Local108Result<DailyBoardDay>>;
  deleteEntry(input:Record<string,unknown>):Promise<Local108Result<DailyBoardDay>>;
  resolveAiConflict(input:Record<string,unknown>):Promise<Local108Result<DailyBoardDay>>;
  cancelRefine(input:{date:string}):Promise<Local108Result<{canceled:boolean}>>;
  cleanupRuns(input:{olderThanDays:number}):Promise<Local108Result<{deleted:number}>>;
  onUpdated(callback:(event:{date:string})=>void):()=>void;
  onProgress(callback:(event:Record<string,unknown>)=>void):()=>void;
  onScheduledReady(callback:(event:{date:string})=>void):()=>void;
}
export interface Local108BridgeAdditions {
  dailyBoard:DailyBoardBridge;webLlm:WebLlmBridge;
  workspace:{reorder(ids:string[]):Promise<{success:boolean;error?:string}>};
  browser:{createTab?(url?:string,opts?:{sessionId?:string}):Promise<{tabId:string}>;openWindow?(url?:string,opts?:{newTab?:boolean;sessionId?:string}):Promise<void>;importCookies(options?:{scope:'shared'|'web-llm'}):Promise<{ok:boolean;canceled?:boolean;parsed?:number;imported?:number;skipped?:number;error?:string}>;pageContext(tabId?:string):Promise<{ok:boolean;title?:string;url?:string;text?:string;error?:string}>};
  butler?:{
    createMemory(input:{type?:'user'|'feedback'|'project'|'reference';name?:string;description:string;tags?:string[]|string;projectPath?:string;pinned?:boolean}):Promise<{success:boolean;action?:string;memory?:Record<string,unknown>;error?:string}>;
    updateMemory(memoryId:string,input:{name?:string;description?:string;tags?:string[]|string;projectPath?:string;pinned?:boolean}):Promise<{success:boolean;memory?:Record<string,unknown>;error?:string}>;
  };
}
declare global {
  interface Window {
    development: {
      skills: {
        cleanupDuplicates(): Promise<{ success?: boolean; removed: number; removedIds: string[]; removedNames: string[]; error?: string }>;
      };
      pet: {
        importImage():Promise<{success:boolean;canceled?:boolean;error?:string;media?:AppearanceMedia}>;
        discardImage(id:string):Promise<{success:boolean;error?:string}>;
        onPersonaChanged(callback:(persona:PetPersona)=>void):()=>void;
      };
      inputFlow: {
        get(sessionId:string):Promise<InputFlowState>;
        cancel(sessionId:string,inputId:string):Promise<{success:boolean;removed:boolean;text?:string;inputId?:string;reason?:string;error?:string}>;
        resolve(sessionId:string,inputId:string,action:'restore'|'dismiss'|'ack-draft'):Promise<{success:boolean;text?:string;inputId?:string;error?:string}>;
        settle(sessionId:string):Promise<{success:boolean;settled?:number;error?:string}>;
        retry(sessionId:string,inputId:string):Promise<{success:boolean;error?:string}>;
        update(sessionId:string,inputId:string,text:string):Promise<{success:boolean;inputId?:string;previousInputId?:string;text?:string;error?:string}>;
        move(sessionId:string,inputId:string,direction:'up'|'down'):Promise<{success:boolean;inputId?:string;error?:string}>;
        clear(sessionId:string):Promise<{success:boolean;removed:number;error?:string}>;
        sendNow(sessionId:string,inputId:string):Promise<{success:boolean;inputId?:string;promotedFrom?:string;dispatched?:boolean;error?:string}>;
        onChanged(callback:(state:InputFlowState)=>void):()=>void;
      };
      streamRecovery: {
        get(sessionId:string):Promise<{sessionId:string;active:boolean;attempt:number;maxAttempts:number;code:string|null;label:string|null;zhReason:string|null;enReason:string|null;retryAt:number|null;exhausted:boolean;version:number}|null>;
        continue(sessionId:string):Promise<{success:boolean;mode?:string;error?:string}>;
        onChanged(callback:(state:{sessionId:string;active:boolean;attempt:number;maxAttempts:number;code:string|null;label:string|null;zhReason:string|null;enReason:string|null;retryAt:number|null;exhausted:boolean;version:number})=>void):()=>void;
      };
      checkpoints: {
        list(params:{workspaceRoot:string;sessionId?:string}):Promise<{ok:boolean;workspaceRoot?:string;workspaceName?:string;checkpoints?:Array<{id:string;sessionId?:string;label?:string;kind?:'auto'|'manual'|'safety';createdAt:string;commitHash?:string;isSafetyBackup?:boolean;changedCount?:number;targetFiles?:string[];files?:string[]}>;error?:string}>;
        create(params:{sessionId?:string;workspaceRoot:string;label?:string}):Promise<{ok:boolean;checkpoint?:{id:string;label?:string;kind?:'auto'|'manual'|'safety';createdAt:string};deduplicated?:boolean;error?:string}>;
        diff(params:{workspaceRoot:string;checkpointId:string}):Promise<{ok:boolean;modified?:string[];added?:string[];deleted?:string[];fileDetails?:Array<{path:string;status:'M'|'A'|'D';additions:number|null;deletions:number|null;binary?:boolean}>;totalAdditions?:number;totalDeletions?:number;totalChanged?:number;error?:string}>;
        restore(params:{sessionId?:string;workspaceRoot:string;checkpointId:string;createSafetyBackup?:boolean}):Promise<{ok:boolean;restoredCount?:number;removedFiles?:string[];removedCount?:number;safetyCheckpointId?:string|null;error?:string}>;
        delete(params:{workspaceRoot:string;checkpointId:string}):Promise<{ok:boolean;deletedId?:string;removedCount?:number;remaining?:number;error?:string}>;
        clear(params:{sessionId?:string;workspaceRoot:string;keepManual?:boolean;keepLatest?:number}):Promise<{ok:boolean;removedCount?:number;remaining?:number;error?:string}>;
        onUpdated(callback:(event:{workspaceRoot?:string;sessionId?:string})=>void):()=>void;
      };
      startup: {
        launchContext():Promise<{managed:boolean;openingWindow:boolean;pending:boolean}>;
        get():Promise<StartupResult>;
        save(config:StartupConfig):Promise<StartupResult>;
        importAudio():Promise<StartupResult>;
        removeAudio():Promise<StartupResult>;
      };
      attachments: {
        pick():Promise<string[]>;
        cacheImages(sessionId:string, paths:string[]):Promise<{cached:number}>;
      };
      chatFiles: {
        readImage(path:string, context?:{sessionId?:string;workingDirectory?:string;workspaceId?:string;additionalDirectories?:string[]}):Promise<{kind:string;path?:string;dataUrl?:string;fromCache?:boolean;error?:string}>;
        prepare(path:string, context?:{sessionId?:string;accessMode?:string;workingDirectory?:string;workspaceId?:string;additionalDirectories?:string[];rawPath?:string;sessionHints?:string[];pickedCandidate?:boolean}):Promise<{success:boolean;canceled?:boolean;handled?:boolean;ambiguous?:boolean;candidates?:Array<{path:string;rel:string;kind:'file'|'directory'}>;path?:string;kind?:'file'|'directory';readOnly?:boolean;error?:string}>;
      };
      appearance: {
        get():Promise<AppearanceResult>;
        importMedia():Promise<AppearanceResult>;
        discardMedia(id:string):Promise<AppearanceResult>;
        save(config:AppearanceConfig):Promise<AppearanceResult>;
        onChanged(callback:(value:{config:AppearanceConfig;media:AppearanceMedia|null})=>void):()=>void;
      };
      collaboration: {
        get(): Promise<CollaborationSettings>;
        save(value: CollaborationSettings): Promise<CollaborationSettings>;
      };
      getRuntimeInfo(): Promise<DevelopmentRuntimeInfo>;
      getRequestSummary(sessionId:string):Promise<null|{stage:'adapter'|'outbound';adapter?:string;protocol?:string;model:string;configuredEffort?:string|null;permissionMode?:string|null;parameters:Record<string,string|number>|null;toolCount:number|null;recordedAt:string;httpStatus?:number;failure?:string}>;
      /** Legacy access metadata only; the removed services do not listen on these reserved ports. */
      getServiceAccess(): Promise<{localAuth:{port:number;capability:string};meeting:{port:number;capability:string}}>;
    };
  }
}
