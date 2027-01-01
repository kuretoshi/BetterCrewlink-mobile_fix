import { heroTransformFor } from '../common/HeroTransformState';
import { wallEarFor } from '../common/WallEarState';
import { AmongUsState, GameState, Player } from '../common/AmongUsState';
import { ISettings, ILobbySettings, NosGluttonySwallowVoice } from '../common/ISettings';
import { AmongUsMaps, CameraLocation } from '../common/AmongusMap';
import { poseCollide } from '../common/ColliderMap';
import { isSnrJackal, isSnrNeutralKiller, isSnrSidekick } from '../common/SnrRole';
import { canTohHearGhosts } from '../common/TohGhostRoles';
import { chargingMegaphone, megaphoneGain, portableMegaphoneExtraRange } from './megaphoneVoice';
import { isPlayerImpostor, withImpostorClassification } from '../common/Impostor';

export interface MuffleSetting {
	type: BiquadFilterType;
	frequency: number;
	q: number;
}

export interface VoiceAudioInput {
	airshipSpawnFallback?: boolean;
	rokuroBodyOrigin?: boolean;
	state: AmongUsState;
	settings: ISettings;
	activeLobbySettings: ILobbySettings;
	me: Player;
	other: Player;
	maxDistance: number;
	impostorRadioClientId: number;
	impostorRadioClientIds?: readonly number[];
	nosJackalRadioHearable?: boolean;
	nosImpostorRadioHearable?: boolean;
}

/**
 * `null` on an effect field means "leave the node as it is"; `false` means "ensure disconnected".
 */
export interface VoiceAudioResult {
	gain: number;
	panPosition: [number, number] | null;
	panMaxDistance: number | null;
	muffle: MuffleSetting | false | null;
	reverb: boolean | null;
	reverbStrength?: number;
	radioEcho: boolean;
}

function distance(panPos: [number, number]): number {
	return Math.sqrt(panPos[0] * panPos[0] + panPos[1] * panPos[1]);
}

function isGluttonySwallowed(state: AmongUsState, player: Player): boolean {
	return state.mod === 'NoS' && state.nosAddonIds?.includes('UchuAddon') === true &&
		player.nosPlayer?.addonData === 100;
}

function applyGluttonySwallowVoice(
	audio: VoiceAudioResult, mode: NosGluttonySwallowVoice
): VoiceAudioResult {
	if (mode !== 'quiet' || audio.gain <= 0) return audio;
	return {
		...audio,
		gain: audio.gain * 0.1,
		muffle: { type: 'lowpass', frequency: 450, q: Math.SQRT1_2 },
	};
}

function isFalling(state: AmongUsState, player: Player): boolean {
	return (
		state.mod === 'SUPER_NEW_ROLES' &&
		state.gameState === GameState.TASKS &&
		player.snrPushedFalling === true &&
		player.isDead &&
		!player.disconnected &&
		!player.isDummy
	);
}

function fallingVoicePlayer(state: AmongUsState, player: Player): Player {
	return isFalling(state, player) ? { ...player, ...player.snrPushOrigin, isDead: false } : player;
}

function nosVoicePlayer(state: AmongUsState, player: Player, local: boolean): Player {
	if (state.mod !== 'NoS') return player;
	// The published global microphone belongs to the PC host, not a selected mobile guest.
	const x = local && player.isLocal ? state.nosLocalMicPosition?.x : player.nosPlayer?.speakerPositionX;
	const y = local && player.isLocal ? state.nosLocalMicPosition?.y : player.nosPlayer?.speakerPositionY;
	return Number.isFinite(x) && Number.isFinite(y) ? { ...player, x: x!, y: y! } : player;
}

export function voiceHearingDistance(state: AmongUsState, lobby: ILobbySettings, me: Player): number {
	let maxDistance = lobby.maxDistance;
	// NoS neutral roles can see farther than they should hear ordinary conversation.
	const nosNeutral = state.mod === 'NoS' && (me.nosPlayer?.isNeutral === true || me.isThirdParty);
	if (lobby.visionHearing && !nosNeutral && !isPlayerImpostor(state.mod, me)) maxDistance = state.lightRadius + 0.5;
	return maxDistance <= 0.6 ? 1 : maxDistance;
}

function cameraPanPosition(state: AmongUsState, other: Player): [number, number] | undefined {
	if (state.currentCamera !== CameraLocation.NONE && state.currentCamera !== CameraLocation.Skeld) {
		const cameraPos = AmongUsMaps[state.map].cameras[state.currentCamera];
		return [other.x - cameraPos.x, other.y - cameraPos.y];
	}
	if (state.currentCamera === CameraLocation.Skeld) {
		let closest = 999;
		let cameraPos = { x: 999, y: 999 };
		for (const camera of Object.values(AmongUsMaps[state.map].cameras)) {
			const cameraDist = Math.sqrt(Math.pow(other.x - camera.x, 2) + Math.pow(other.y - camera.y, 2));
			if (closest > cameraDist) {
				closest = cameraDist;
				cameraPos = camera;
			}
		}
		if (closest !== 999) {
			return [other.x - cameraPos.x, other.y - cameraPos.y];
		}
	}
	return undefined;
}

export function calculateVoiceAudio(input: VoiceAudioInput): VoiceAudioResult {
	const audio = calculateBaseVoiceAudio(input);
	const { state, other } = input;
	if (
		audio.gain > 0 && state.gameState === GameState.TASKS && state.mod === 'NoS' &&
		state.nosAddonIds?.includes('tanuki.bcl.roles') && !other.isDead &&
		Array.isArray(state.nosKites) && state.nosKites.includes(other.id)
	) {
		audio.gain *= 0.45;
		audio.radioEcho = true;
		audio.reverb = true;
		audio.reverbStrength = 35;
	}
	return audio;
}

function calculateBaseVoiceAudio(input: VoiceAudioInput): VoiceAudioResult {
	const { state, settings, activeLobbySettings, impostorRadioClientId } = input;
	const localPlayer = fallingVoicePlayer(state, withImpostorClassification(state.mod, input.me));
	const remotePlayer = fallingVoicePlayer(state, withImpostorClassification(state.mod, input.other));
	const swallowed = isGluttonySwallowed(state, remotePlayer);
	const swallowVoiceMode: NosGluttonySwallowVoice =
		swallowed && state.gameState === GameState.TASKS && !remotePlayer.isDead
			? (activeLobbySettings.nosGluttonySwallowVoice ?? 'mute') : 'normal';
	const ear = wallEarFor(state, input.me);
	const me = ear ? { ...localPlayer, x: ear.x, y: ear.y } : nosVoicePlayer(state, localPlayer, true);
	const other = input.rokuroBodyOrigin
		? remotePlayer : nosVoicePlayer(state, remotePlayer, false);

	const extraRange = me.isDead || ear ? 0 : portableMegaphoneExtraRange(state, other);
	const maxDistance = ear?.range ?? input.maxDistance + extraRange;
	const result: VoiceAudioResult = {
		gain: 0,
		panPosition: null,
		panMaxDistance: ear || extraRange > 0 ? maxDistance : null,
		muffle: null,
		reverb: null,
		radioEcho: false,
	};

	if (
		other.disconnected ||
		other.isDummy ||
		(state.mod === 'NoS' &&
			activeLobbySettings.nosFixerJammingVoiceBlock !== false &&
			(me.nosPlayer?.isJammed === true || other.nosPlayer?.isJammed === true))
	) {
		return result;
	}
	// NoS keeps the victim audible to its swallower and hides it from other listeners.
	// Preserve that range even for radio/megaphone; never blanket-mute the swallower.
	if (swallowVoiceMode === 'mute' && distance([other.x - me.x, other.y - me.y]) > maxDistance) return result;
	if (
		state.gameState === GameState.TASKS &&
		me.isImpostor &&
		((state.mod === 'SUPER_NEW_ROLES' && activeLobbySettings.snrBuskerReviveHideVoice === true &&
			other.snrRole?.role.name === 'Busker' &&
			other.snrRole.buskerPseudocideActive === true) ||
			(state.mod === 'NoS' && activeLobbySettings.nosBuskerReviveHideVoice === true &&
				other.nosRole?.roleName === 'busker' &&
				other.nosIsPseudocide === true))
	) return result;

	let panPos: [number, number] = [other.x - me.x, other.y - me.y];
	const roleLowpass =
		(!other.isDead && heroTransformFor(state, other.id)?.lowpass === true) ||
		(state.mod === 'NoS' &&
			activeLobbySettings.nosFixerJammingLowpass === true &&
			activeLobbySettings.nosFixerJammingVoiceBlock === false &&
			(me.nosPlayer?.isJammed === true || other.nosPlayer?.isJammed === true));
	const megaphone = chargingMegaphone(state, other);
	if (megaphone && !ear && !me.isDead && !activeLobbySettings.deadOnly) {
		const commsBlocked = activeLobbySettings.commsSabotage && state.comsSabotaged && !me.isImpostor;
		return applyGluttonySwallowVoice({
			gain: commsBlocked ? 0 : megaphoneGain(megaphone.range, other.x - me.x, other.y - me.y),
			panPosition: settings.enableSpatialAudio ? panPos : [0, 0],
			panMaxDistance: megaphone.range,
			muffle: roleLowpass ? { type: 'lowpass', frequency: 1200, q: Math.SQRT1_2 } : false,
			reverb: false,
			radioEcho: false,
		}, swallowVoiceMode);
	}
	let endGain: number;
	let wallCheckEnabled = false;
	let skipDistanceCheck = false;
	let muffleEnabled = false;
	const meJackal = state.mod === 'SUPER_NEW_ROLES' && isSnrJackal(me.snrRole);
	const otherJackal = state.mod === 'SUPER_NEW_ROLES' && isSnrJackal(other.snrRole);
	const meSidekick = state.mod === 'SUPER_NEW_ROLES' && isSnrSidekick(me.snrRole);
	const otherSidekick = state.mod === 'SUPER_NEW_ROLES' && isSnrSidekick(other.snrRole);
	const meJackalTeam = meJackal || meSidekick;
	const otherJackalTeam = otherJackal || otherSidekick;
	const snrVentConversation =
		meJackalTeam &&
		otherJackalTeam &&
		(meSidekick || otherSidekick ? activeLobbySettings.sidekickTalkInVents : activeLobbySettings.jackalTalkInVents);
	const snrNeutralKillerGhosts =
		state.mod === 'SUPER_NEW_ROLES' && activeLobbySettings.jackalHaunting && isSnrNeutralKiller(me.snrRole);
	const nosKillerGhosts =
		state.mod === 'NoS' &&
		activeLobbySettings.nosNeutralKillerHaunting &&
		me.nosPlayer?.isNeutral === true &&
		me.nosPlayer.isKiller === true &&
		me.nosPlayer.isImpostor === false;
	const canHearGhosts = resolveGhostHearing();
	function resolveGhostHearing(): boolean {
		if (state.mod === 'TOH4E')
			return canTohHearGhosts(activeLobbySettings, me.tohRole, me.vanillaIsImpostor ?? me.isImpostor);
		if (meJackal) return snrNeutralKillerGhosts;
		if (meSidekick) return activeLobbySettings.sidekickHaunting;
		return nosKillerGhosts || snrNeutralKillerGhosts || (me.isImpostor && activeLobbySettings.haunting);
	}
	const radioOnlyMode = activeLobbySettings.impostorRadioOnlyMode === true;
	const radioEnabled = activeLobbySettings.impostorRadioEnabled || radioOnlyMode;
	const activeRadioClientIds =
		input.impostorRadioClientIds ?? (impostorRadioClientId >= 0 ? [impostorRadioClientId] : []);
	const otherUsingRadio = activeRadioClientIds.includes(other.clientId);
	const receivingImpostorRadio =
		state.mod !== 'NoS' && !me.isDead && me.isImpostor && other.isImpostor && otherUsingRadio;
	const jackalRadioEnabled = activeLobbySettings.jackalRadioEnabled === true && !radioOnlyMode;
	const ghostReceivingRadio =
		state.mod !== 'NoS' &&
		me.isDead &&
		!other.isDead &&
		otherUsingRadio &&
		(other.isImpostor ? radioEnabled : jackalRadioEnabled);
	const receivingJackalRadio =
		!me.isDead &&
		meJackalTeam &&
		otherJackalTeam &&
		activeLobbySettings.jackalRadioEnabled === true &&
		!radioOnlyMode &&
		otherUsingRadio;
	const receivingNosJackalRadio =
		state.mod === 'NoS' &&
		activeLobbySettings.jackalRadioEnabled === true &&
		!radioOnlyMode &&
		otherUsingRadio &&
		input.nosJackalRadioHearable === true;
	const receivingNosImpostorRadio =
		state.mod === 'NoS' && radioEnabled && otherUsingRadio && input.nosImpostorRadioHearable === true;
	const canHearRadio =
		(receivingImpostorRadio && radioEnabled) ||
		ghostReceivingRadio ||
		receivingJackalRadio ||
		receivingNosJackalRadio ||
		receivingNosImpostorRadio;

	switch (state.gameState) {
		case GameState.MENU:
			return result;

		case GameState.LOBBY:
			endGain = 1;
			break;

		case GameState.TASKS:
			endGain = 1;

			if (activeLobbySettings.meetingGhostOnly || (radioOnlyMode && !me.isDead)) {
				endGain = 0;
			}
			if (!me.isDead && activeLobbySettings.commsSabotage && state.comsSabotaged && !me.isImpostor) {
				endGain = 0;
			}

			if (
				other.inVent &&
				!((meJackalTeam || otherJackalTeam) && me.inVent
					? snrVentConversation
					: activeLobbySettings.hearImpostorsInVents || (activeLobbySettings.impostersHearImpostersInvent && me.inVent))
			) {
				endGain = 0;
			}
			wallCheckEnabled = activeLobbySettings.wallsBlockAudio && !me.isDead && !ear;
			if (otherUsingRadio && !canHearRadio) {
				endGain = 0;
			} else if (canHearRadio) {
				endGain = 1;
				skipDistanceCheck = true;
				muffleEnabled = true;
				result.radioEcho = true;
				result.muffle = { type: 'highpass', frequency: 1000, q: 10 };
			}

			if (!me.isDead && other.isDead && canHearGhosts) {
				result.reverb = true;
				wallCheckEnabled = false;
				if (radioOnlyMode) endGain = 1;
				endGain *= settings.ghostVolumeAsImpostor / 100;
			} else if (other.isDead && !me.isDead) {
				endGain = 0;
			}
			if (
				!me.isDead &&
				meJackalTeam &&
				me.inVent &&
				!other.inVent &&
				!(meJackal ? activeLobbySettings.jackalHearOutsideVents : activeLobbySettings.sidekickHearOutsideVents)
			)
				endGain = 0;
			break;

		case GameState.DISCUSSION: {
			panPos = [0, 0];
			endGain = 1;
			if (!me.isDead && other.isDead) {
				endGain = 0;
			}
			if (otherUsingRadio) endGain = canHearRadio ? 1 : 0;
			if (otherUsingRadio && canHearRadio) {
				muffleEnabled = true;
				result.radioEcho = true;
				result.muffle = { type: 'highpass', frequency: 1000, q: 10 };
			}
			break;
		}

		case GameState.UNKNOWN:
		default:
			endGain = 0;
			break;
	}

	if (state.lightRadiusChanged) {
		result.panMaxDistance = maxDistance;
	}

	if (!other.isDead || state.gameState !== GameState.TASKS || !canHearGhosts || me.isDead) {
		result.reverb = false;
	}
	if (isFalling(state, input.other)) {
		result.reverb = activeLobbySettings.snrPushReverb !== false;
		result.reverbStrength = settings.snrPushReverbStrength ?? 100;
	}

	if (activeLobbySettings.deadOnly) {
		panPos = [0, 0];
		if (!me.isDead || !other.isDead) {
			endGain = 0;
		}
	}

	let isOnCamera = state.currentCamera !== CameraLocation.NONE;
	if (!skipDistanceCheck && distance(panPos) > maxDistance) {
		if (ear || !activeLobbySettings.hearThroughCameras || state.gameState !== GameState.TASKS) {
			return result;
		}

		panPos = cameraPanPosition(state, other) ?? panPos;

		if (distance(panPos) > maxDistance) {
			return result;
		}
	} else {
		if (
			!skipDistanceCheck &&
			wallCheckEnabled &&
			poseCollide({ x: me.x, y: me.y }, { x: other.x, y: other.y }, state.map, state.closedDoors)
		) {
			return result;
		}
		isOnCamera = false;
	}

	const inVentMuffle = (me.inVent && !me.isDead) || (other.inVent && !other.isDead);
	if ((inVentMuffle || isOnCamera) && state.gameState === GameState.TASKS) {
		result.muffle = {
			type: 'lowpass',
			frequency: isOnCamera ? 2300 : 2000,
			q: isOnCamera ? -15 : 20,
		};
		if (endGain === 1) endGain = isOnCamera ? 0.8 : 0.5;
	} else if (!muffleEnabled) {
		result.muffle = false;
	}
	if (roleLowpass) {
		result.muffle = { type: 'lowpass', frequency: 1200, q: Math.SQRT1_2 };
	}

	if (!settings.enableSpatialAudio || skipDistanceCheck) {
		panPos = [0, 0];
	}

	result.panPosition = panPos;
	result.gain = endGain;
	return applyGluttonySwallowVoice(result, swallowVoiceMode);
}
