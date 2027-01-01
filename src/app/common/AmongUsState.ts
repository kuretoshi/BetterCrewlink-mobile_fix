import type { DyingVoiceState } from './DyingVoiceState';
import { CameraLocation, MapType } from './AmongusMap';
import type { MegaphoneState } from './MegaphoneState';
import type { ILobbySettings } from './ISettings';
import { ModsType } from './Mods';
import type { SnrLiveRole } from './SnrRole';
import type { NosPlayerData, NosRadioData } from './NosSnapshot';
import type { NosRole } from './NosRole';
import type { TohRole, TohRoleDefinition } from './TohRole';

// --- verbatim from bettercrewlink (desktop) v3.2.1 src/common/AmongUsState.ts,
// with one documented mobile-only addition on `Player` (`isbetter`, set locally when
// a peer is a known BetterCrewLink desktop Mobile Host - see ConnectionController).
// See scripts/check-schema-drift.mjs for the field-coverage check against desktop.

export interface AmongUsState {
	nosParrots?: import('./ParrotState').ParrotState[];
	nosBitCharacters?: import('./BitCharacterState').BitCharacterState[];
	nosWallEars?: import('./WallEarState').WallEarState[];
	nosLimitSpeechMuted?: number[];
	nosKites?: number[];
	nosVoiceJamming?: import('./VoiceJammingState').VoiceJammingState[];
	nosHeroTransforms?: import('./HeroTransformState').HeroTransformState[];
	nosInterviews?: import('./InterviewState').InterviewState[];
	nosDyingVoices?: DyingVoiceState[];
	gameState: GameState;
	oldGameState: GameState;
	lobbyCodeInt: number;
	lobbyCode: string;
	players: Player[];
	isHost: boolean;
	clientId: number;
	hostId: number;
	comsSabotaged: boolean;
	currentCamera: CameraLocation;
	map: MapType;
	lightRadius: number;
	lightRadiusChanged: boolean;
	closedDoors: number[];
	maxPlayers: number;
	mod: ModsType;
	oldMeetingHud: boolean;
}

export interface Player {
	ptr: number;
	id: number;
	clientId: number;
	name: string;
	nameHash: number;
	playerConfigId: number;
	friendCode: string;
	playerUid: string;
	playerIdentifier: string;
	colorId: number;
	hatId: string;
	petId: number;
	skinId: string;
	visorId: string;
	disconnected: boolean;
	isImpostor: boolean;
	isDead: boolean;
	taskPtr: number;
	objectPtr: number;
	isLocal: boolean;
	shiftedColor: number;
	bugged: boolean;
	x: number;
	y: number;
	inVent: boolean;
	isDummy: boolean;

	/** Mobile-only: true when this player's peer is a known BetterCrewLink Mobile Host. */
	isbetter: boolean;
}

export enum GameState {
	LOBBY,
	TASKS,
	DISCUSSION,
	MENU,
	UNKNOWN,
}

export interface Client {
	playerId: number;
	clientId: number;
}
// eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style -- keep desktop's shape
export interface SocketClientMap {
	[socketId: string]: Client;
}
// eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style -- keep desktop's shape
export interface ClientBoolMap {
	[clientId: number]: boolean; // isTalking
}

// eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style -- keep desktop's shape
export interface AudioConnected {
	[peer: string]: boolean; // isConnected
}

// eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style -- keep desktop's shape
export interface numberStringMap {
	[index: number]: string;
}

export interface VoiceState {
	otherTalking: ClientBoolMap;
	playerSocketIds: numberStringMap;
	otherDead: ClientBoolMap;
	socketClients: SocketClientMap;
	audioConnected: AudioConnected;
	impostorRadioClientId: number;
	impostorRadioClientIds?: number[];
	localTalking: boolean;
	localIsAlive: boolean;
	muted: boolean;
	deafened: boolean;
	mod: ModsType;
}
// --- end verbatim block ---

/** Mobile-host extensions used by newer Among Us disguise sabotages. */
export interface AmongUsState {
	mushroomMixupSabotaged?: boolean;
	camouflaged?: boolean;
	mixupSabotaged?: boolean;
	airshipMeetingByOutfit?: boolean;
	nosReadStatus?: { failed: boolean; message: string; schemaVersion?: number };
	nosLoadedContents?: { path: string; status: string; data?: unknown };
	nosLocalMicPosition?: { x: number; y: number };
	nosLocalIsPseudocide?: boolean;
	/** Desktop meeting-page metadata, retained for protocol compatibility. */
	snrMeeting?: { enabled: boolean; currentPage: number; playerIds: number[] };
	nosRadios?: NosRadioData[];
	nosAddonIds?: string[];
	nosMegaphones?: MegaphoneState[];
	nosPortableMegaphones?: { playerId: number; extraRange: number }[];
	nosBibiriEchoes?: { playerId: number; unixMs: number }[];
	/** Host clock for voice events; phone and PC clocks need not agree. */
	nosVoiceFrameTime?: number;
	tohRoleCatalog?: TohRoleDefinition[];
	debug?: Record<string, unknown>;
}

export interface Player {
	appearanceName?: string;
	currentOutfit?: number;
	appearanceColorId?: number;
	appearanceHatId?: string;
	appearanceSkinId?: string;
	appearanceVisorId?: string;
	appearanceId?: string;
	rolePtr?: number;
	roleTeam?: number;
	nosLobbyColor?: string;
	roleName?: string;
	snrRole?: SnrLiveRole;
	snrPushedFalling?: boolean;
	snrPushOrigin?: { x: number; y: number };
	snrHat2Id?: string;
	snrVisor2Id?: string;
	/** Finished local SNR PNGs supplied by the selected PC host; already sized and tinted. */
	snrCosmetics?: Partial<Record<'skin' | 'hat' | 'hatBack' | 'visor' | 'hat2' | 'hat2Back' | 'visor2', string>>;
	/** Legacy SNR visors use a centered pivot and fixed 115 pixels per unit. */
	snrCosmeticScale?: Partial<Record<'visor' | 'visor2', boolean>>;
	nosPlayer?: NosPlayerData;
	nosRole?: NosRole;
	/** Relayed by the desktop host from the Busker player's own NoS snapshot. */
	nosIsPseudocide?: boolean;
	/** Old hosts send local URLs; updated hosts send nos-web:// SHA-256 asset references. */
	nosCosmetics?: Partial<Record<'skin' | 'hat' | 'hatBack' | 'visor' | 'bodyMask', string>>;
	tohRole?: TohRole;
	vanillaIsImpostor?: boolean;
	/** Host-confirmed TOH faction flag; never a substitute role name. */
	tohImpostor?: boolean;
	isThirdParty?: boolean;
}

/** Mobile-only: the payload a desktop Mobile Host broadcasts to the `<lobbyCode>_mobile` room. */
export interface MobileData {
	nosVoiceFrameTime?: number;
	gameState: AmongUsState;
	lobbySettings: ILobbySettings;
	/** At most one bounded, already processed PNG per frame; normal frames only carry references. */
	nosCosmeticAssets?: Record<string, string>;
}
