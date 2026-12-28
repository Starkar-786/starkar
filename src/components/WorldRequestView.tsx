import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from '../lib/db';
import { ONLINE_TIMEOUT_MS, fetchProfilesPresenceOnce, usePresenceMap } from '../lib/presence';
import {
  Crown,
  LogOut,
  Mic,
  MicOff,
  MoreVertical,
  Radio,
  RefreshCw,
  Send,
  Smile,
  Sparkles,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { db, ensureSupabase } from '../lib/db';
import { useAuth } from '../contexts/AuthContext';
import {
  EMOJI_BY_CATEGORY,
  EMOJI_CATEGORIES,
  STARKAR_GIFS,
  STARKAR_STICKERS,
  StarkarGifCard,
  StarkarStickerBadge,
  type EmojiCategoryId,
} from '../lib/worldStickers';
import type {
  PresenceDoc,
  WorldMode,
  WorldRoom,
  WorldRoomMember,
  WorldRoomMessage,
  WorldRoomSignal,
} from '../lib/types';
import { Avatar, FourFriendsIcon } from './BrandMark';

interface WorldRequestViewProps {
  activeRoomId: string | null;
  onChangeRoom: (roomId: string | null) => void;
  onViewProfile?: (uid: string) => void;
}

const MODE_OPTIONS: Array<{ mode: WorldMode; title: string; subtitle: string; maxMembers: number }> = [
  { mode: 'duo', title: 'DUO', subtitle: '2 Members', maxMembers: 2 },
  { mode: 'trio', title: 'TRIO', subtitle: '3 Members', maxMembers: 3 },
  { mode: 'squad', title: 'SQUAD', subtitle: '4 Members', maxMembers: 4 },
];

const USER_COLOR_CLASSES = [
  'text-sky-500',
  'text-emerald-500',
  'text-amber-400',
  'text-fuchsia-400',
  'text-rose-400',
  'text-cyan-400',
];

const WORLD_REQUEST_TTL_MS = 30 * 1000;
const WORLD_REQUEST_COOLDOWN_SEC = 15;
const AUTO_EXIT_TIMEOUT_MS = 10 * 1000;

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 6,
};

const AUDIO_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
  video: false,
};

interface BroadcastVoicePayload {
  fromUid: string;
  toUid?: string;
  kind: 'offer' | 'answer' | 'ice' | 'ready' | 'speaking';
  payload?: string;
  speaking?: boolean;
  signalId?: string;
}

function RemoteAudio({
  stream,
  muted,
  onAutoplayBlocked,
}: {
  stream: MediaStream;
  muted: boolean;
  onAutoplayBlocked?: (blocked: boolean) => void;
}) {
  const ref = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    el.muted = muted;
    el.volume = 1;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => onAutoplayBlocked?.(false))
        .catch(() => onAutoplayBlocked?.(true));
    }
  }, [stream, muted, onAutoplayBlocked]);

  return <audio ref={ref} autoPlay playsInline muted={muted} className="hidden" />;
}

export function WorldRequestView({
  activeRoomId,
  onChangeRoom,
  onViewProfile,
}: WorldRequestViewProps) {
  const { profile } = useAuth();
  const [selectedMode, setSelectedMode] = useState<WorldMode>('duo');
  const [creating, setCreating] = useState(false);
  const [lobbyError, setLobbyError] = useState('');

  // Active room state
  const [room, setRoom] = useState<WorldRoom | null>(null);
  const [members, setMembers] = useState<WorldRoomMember[]>([]);
  const [messages, setMessages] = useState<WorldRoomMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [showEmoji, setShowEmoji] = useState(false);
  const [pickerTab, setPickerTab] = useState<'emoji' | 'gif'>('emoji');
  const [emojiCategory, setEmojiCategory] = useState<EmojiCategoryId>('starkar');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'voice'>('chat');
  const [roomNotice, setRoomNotice] = useState('');
  const [followingMap, setFollowingMap] = useState<Record<string, boolean>>({});
  const [followBusy, setFollowBusy] = useState<string | null>(null);
  const [openMenuUid, setOpenMenuUid] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [sendingRoomRequest, setSendingRoomRequest] = useState(false);

  const { presenceMap } = usePresenceMap();
  const offlineSinceRef = useRef<Map<string, number>>(new Map());
  const handlingExitRef = useRef<Set<string>>(new Set());

  // Invite online followers modal
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [loadingFollowers, setLoadingFollowers] = useState(false);
  const [onlineFollowers, setOnlineFollowers] = useState<PresenceDoc[]>([]);
  const [invitedUids, setInvitedUids] = useState<Set<string>>(() => new Set());

  // WebRTC voice state (Mic ON/OFF and Speaker Mute/Unmute are strictly separate)
  const [micOn, setMicOn] = useState(false);
  const [micConnected, setMicConnected] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [micPermission, setMicPermission] = useState<'granted' | 'prompt' | 'denied' | 'unknown'>('unknown');
  const [voiceError, setVoiceError] = useState('');
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [connectedPeerIds, setConnectedPeerIds] = useState<string[]>([]);
  const [speakingMap, setSpeakingMap] = useState<Record<string, boolean>>({});
  const [reconnecting, setReconnecting] = useState(false);

  const localStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const makingOfferRef = useRef<Set<string>>(new Set());
  const processedSignalsRef = useRef<Set<string>>(new Set());
  const voiceChannelRef = useRef<{
    send: (msg: { type: 'broadcast'; event: string; payload: BroadcastVoicePayload }) => Promise<unknown>;
  } | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analysersRef = useRef<Map<string, { analyser: AnalyserNode; data: Uint8Array<ArrayBuffer>; source: MediaStreamAudioSourceNode }>>(new Map());
  const lastSpeakingSentRef = useRef<boolean>(false);
  const micOnRef = useRef<boolean>(false);
  const membersRef = useRef<WorldRoomMember[]>([]);
  const remoteStreamsRef = useRef<Record<string, MediaStream>>({});
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    micOnRef.current = micOn;
  }, [micOn]);

  useEffect(() => {
    membersRef.current = members;
  }, [members]);

  useEffect(() => {
    remoteStreamsRef.current = remoteStreams;
  }, [remoteStreams]);

  const isLeader = Boolean(room && profile?.uid && room.leaderId === profile.uid);

  const syncConnectedPeers = useCallback(() => {
    const active: string[] = [];
    peersRef.current.forEach((pc, uid) => {
      const state = pc.connectionState;
      const iceState = pc.iceConnectionState;
      if (
        state === 'connected' ||
        iceState === 'connected' ||
        iceState === 'completed' ||
        Boolean(remoteStreamsRef.current[uid])
      ) {
        active.push(uid);
      }
    });
    Object.keys(remoteStreamsRef.current).forEach((uid) => {
      if (!active.includes(uid)) active.push(uid);
    });
    setConnectedPeerIds(active);
  }, []);

  // Tear down an analyser cleanly
  const removeAnalyser = useCallback((key: string) => {
    const item = analysersRef.current.get(key);
    if (item) {
      try {
        item.source.disconnect();
      } catch {
        // Ignore disconnect error
      }
      analysersRef.current.delete(key);
    }
  }, []);

  // Attach Web Audio API analyser for real-time speaking indicator
  const attachAnalyser = useCallback(
    (key: string, stream: MediaStream) => {
      if (typeof window === 'undefined') return;
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      try {
        if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
          audioContextRef.current = new AudioCtx();
        }
        const ctx = audioContextRef.current;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        removeAnalyser(key);
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.6;
        source.connect(analyser);
        const data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        analysersRef.current.set(key, { analyser, data, source });
      } catch {
        // Non-fatal if AudioContext blocked
      }
    },
    [removeAnalyser],
  );

  // Clean up a single peer connection
  const closePeer = useCallback(
    (peerUid: string) => {
      const pc = peersRef.current.get(peerUid);
      if (pc) {
        try {
          pc.ontrack = null;
          pc.onicecandidate = null;
          pc.onconnectionstatechange = null;
          pc.oniceconnectionstatechange = null;
          pc.close();
        } catch {
          // Ignore close error
        }
        peersRef.current.delete(peerUid);
      }
      pendingIceRef.current.delete(peerUid);
      makingOfferRef.current.delete(peerUid);
      removeAnalyser(`remote:${peerUid}`);
      setRemoteStreams((prev) => {
        if (!(peerUid in prev)) return prev;
        const next = { ...prev };
        delete next[peerUid];
        return next;
      });
      setSpeakingMap((prev) => {
        if (!prev[peerUid]) return prev;
        return { ...prev, [peerUid]: false };
      });
      syncConnectedPeers();
    },
    [removeAnalyser, syncConnectedPeers],
  );

  // Clean up all WebRTC peer connections & mic stream (called on leave/end/unmount)
  const stopVoice = useCallback(
    async (updateDocFlag = true) => {
      const peerKeys = Array.from(peersRef.current.keys());
      peerKeys.forEach((uid) => closePeer(uid));

      removeAnalyser('local');
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        void audioContextRef.current.close().catch(() => {});
        audioContextRef.current = null;
      }
      processedSignalsRef.current.clear();
      setRemoteStreams({});
      setConnectedPeerIds([]);
      setSpeakingMap({});
      setMicOn(false);
      setMicConnected(false);
      setSpeakerMuted(false);

      if (updateDocFlag && activeRoomId && profile?.uid) {
        await updateDoc(doc(db, 'world_rooms', activeRoomId, 'members', profile.uid), {
          micOn: false,
          isMuted: false,
        }).catch(() => {});
      }
    },
    [activeRoomId, profile?.uid, closePeer, removeAnalyser],
  );

  // Clean up voice on unmount or room change
  useEffect(() => {
    return () => {
      void stopVoice(false);
    };
  }, [activeRoomId, stopVoice]);

  // Helper to send a WebRTC signal via instant Broadcast + reliable DB fallback
  const emitVoiceSignal = useCallback(
    async (msg: Omit<BroadcastVoicePayload, 'fromUid'>) => {
      if (!activeRoomId || !profile?.uid) return;
      const signalId = `${profile.uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const fullPayload: BroadcastVoicePayload = {
        ...msg,
        fromUid: profile.uid,
        signalId,
      };

      // 1. Instant Supabase Realtime Broadcast (~30ms)
      if (voiceChannelRef.current) {
        void voiceChannelRef.current
          .send({
            type: 'broadcast',
            event: 'voice',
            payload: fullPayload,
          })
          .catch(() => {});
      }

      // 2. DB fallback for offer/answer/ice so signaling still works if Broadcast lags
      if (msg.toUid && (msg.kind === 'offer' || msg.kind === 'answer' || msg.kind === 'ice')) {
        void addDoc(collection(db, 'world_rooms', activeRoomId, 'signals'), {
          fromUid: profile.uid,
          toUid: msg.toUid,
          kind: msg.kind,
          payload: msg.payload || '',
          clientSigId: signalId,
          createdAt: serverTimestamp(),
        }).catch(() => {});
      }
    },
    [activeRoomId, profile?.uid],
  );

  // Flush queued ICE candidates once remoteDescription is set
  const flushPendingIce = useCallback(async (peerUid: string, pc: RTCPeerConnection) => {
    const queue = pendingIceRef.current.get(peerUid);
    if (!queue || queue.length === 0 || !pc.remoteDescription) return;
    pendingIceRef.current.delete(peerUid);
    for (const candidate of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore stale candidate
      }
    }
  }, []);

  // Ensure local audio tracks are attached to an RTCPeerConnection without duplication
  const attachLocalTracksToPeer = useCallback((pc: RTCPeerConnection) => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const audioTracks = stream.getAudioTracks();
    const senders = pc.getSenders();
    const transceivers = typeof pc.getTransceivers === 'function' ? pc.getTransceivers() : [];
    audioTracks.forEach((track) => {
      const existingAudioSender = senders.find(
        (s) =>
          s.track?.kind === 'audio' ||
          transceivers.some((t) => t.sender === s && t.receiver.track?.kind === 'audio'),
      );
      if (existingAudioSender) {
        void existingAudioSender.replaceTrack(track).catch(() => {
          try {
            pc.addTrack(track, stream);
          } catch {
            // Already added
          }
        });
      } else {
        try {
          pc.addTrack(track, stream);
        } catch {
          // Already added
        }
      }
    });
  }, []);

  // Create or retrieve an RTCPeerConnection with full track, ICE, and speaking wiring
  const getOrCreatePeer = useCallback(
    (peerUid: string): RTCPeerConnection => {
      const existing = peersRef.current.get(peerUid);
      if (existing && existing.connectionState !== 'closed' && existing.signalingState !== 'closed') {
        attachLocalTracksToPeer(existing);
        return existing;
      }
      if (existing) {
        closePeer(peerUid);
      }

      const pc = new RTCPeerConnection(RTC_CONFIG);

      if (localStreamRef.current) {
        localStreamRef.current.getAudioTracks().forEach((track) => {
          if (localStreamRef.current) {
            pc.addTrack(track, localStreamRef.current);
          }
        });
      } else {
        // Still allow receiving remote audio right away before local mic is granted
        try {
          pc.addTransceiver('audio', { direction: 'sendrecv' });
        } catch {
          // Ignore on older browsers
        }
      }

      pc.onicecandidate = (evt) => {
        if (evt.candidate) {
          void emitVoiceSignal({
            toUid: peerUid,
            kind: 'ice',
            payload: JSON.stringify(evt.candidate.toJSON()),
          });
        }
      };

      pc.ontrack = (evt) => {
        const stream = evt.streams?.[0] ? evt.streams[0] : new MediaStream([evt.track]);
        setRemoteStreams((prev) => ({ ...prev, [peerUid]: stream }));
        attachAnalyser(`remote:${peerUid}`, stream);
        syncConnectedPeers();
      };

      pc.onconnectionstatechange = () => {
        syncConnectedPeers();
        if (pc.connectionState === 'connected') {
          setReconnecting(false);
          setVoiceError('');
        } else if (pc.connectionState === 'failed') {
          try {
            pc.restartIce();
          } catch {
            // Auto-reconnect watchdog will rebuild peer cleanly
          }
        }
      };

      pc.oniceconnectionstatechange = () => {
        syncConnectedPeers();
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          setReconnecting(false);
          setVoiceError('');
        } else if (pc.iceConnectionState === 'failed') {
          try {
            pc.restartIce();
          } catch {
            // Handled by 3-second watchdog
          }
        }
      };

      peersRef.current.set(peerUid, pc);
      return pc;
    },
    [attachLocalTracksToPeer, attachAnalyser, closePeer, emitVoiceSignal, syncConnectedPeers],
  );

  // Send a WebRTC offer to a specific peer safely (glare-safe)
  const sendOfferToPeer = useCallback(
    async (peerUid: string, forceRestart = false) => {
      if (!activeRoomId || !profile?.uid || peerUid === profile.uid) return;
      if (makingOfferRef.current.has(peerUid)) return;
      makingOfferRef.current.add(peerUid);
      try {
        if (forceRestart) {
          closePeer(peerUid);
        }
        const pc = getOrCreatePeer(peerUid);
        attachLocalTracksToPeer(pc);
        if (pc.signalingState !== 'stable' && !forceRestart) {
          return;
        }
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          ...(forceRestart ? { iceRestart: true } : {}),
        });
        await pc.setLocalDescription(offer);
        await emitVoiceSignal({
          toUid: peerUid,
          kind: 'offer',
          payload: JSON.stringify(offer),
        });
      } catch {
        // Auto-reconnect watchdog retries after 3s
      } finally {
        makingOfferRef.current.delete(peerUid);
      }
    },
    [activeRoomId, profile?.uid, closePeer, getOrCreatePeer, attachLocalTracksToPeer, emitVoiceSignal],
  );

  // Handle incoming signaling message from either Broadcast or DB fallback
  const handleIncomingSignal = useCallback(
    async (sig: BroadcastVoicePayload, dbDocId?: string) => {
      if (!activeRoomId || !profile?.uid) return;
      if (sig.fromUid === profile.uid) return;
      if (sig.toUid && sig.toUid !== profile.uid) return;

      const dedupeKey = sig.signalId || dbDocId;
      if (dedupeKey) {
        if (processedSignalsRef.current.has(dedupeKey)) {
          if (dbDocId) {
            void deleteDoc(doc(db, 'world_rooms', activeRoomId, 'signals', dbDocId)).catch(() => {});
          }
          return;
        }
        processedSignalsRef.current.add(dedupeKey);
        if (processedSignalsRef.current.size > 500) {
          const oldest = processedSignalsRef.current.values().next().value;
          if (oldest) processedSignalsRef.current.delete(oldest);
        }
      }

      if (sig.kind === 'speaking') {
        setSpeakingMap((prev) => ({
          ...prev,
          [sig.fromUid]: Boolean(sig.speaking),
        }));
        return;
      }

      if (sig.kind === 'ready') {
        // Peer just joined / enabled mic -> deterministically let ONE side initiate offer (no collision)
        const existingPc = peersRef.current.get(sig.fromUid);
        const alreadyConnected =
          existingPc &&
          (existingPc.connectionState === 'connected' ||
            existingPc.iceConnectionState === 'connected' ||
            existingPc.iceConnectionState === 'completed');
        if (!alreadyConnected) {
          if (profile.uid > sig.fromUid) {
            await sendOfferToPeer(sig.fromUid);
          } else {
            // Ask the initiator back
            void emitVoiceSignal({ toUid: sig.fromUid, kind: 'ready' });
          }
        }
        return;
      }

      try {
        const pc = getOrCreatePeer(sig.fromUid);
        if (!sig.payload) return;
        const parsed = JSON.parse(sig.payload);

        if (sig.kind === 'offer') {
          const isPolite = profile.uid < sig.fromUid;
          const offerCollision =
            makingOfferRef.current.has(sig.fromUid) || pc.signalingState !== 'stable';

          if (offerCollision && !isPolite) {
            // Impolite peer ignores colliding offer; polite peer accepts ours
            return;
          }

          if (offerCollision && isPolite && pc.signalingState !== 'stable') {
            await Promise.all([
              pc.setLocalDescription({ type: 'rollback' }),
              pc.setRemoteDescription(new RTCSessionDescription(parsed)),
            ]);
          } else {
            await pc.setRemoteDescription(new RTCSessionDescription(parsed));
          }

          attachLocalTracksToPeer(pc);
          await flushPendingIce(sig.fromUid, pc);

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await emitVoiceSignal({
            toUid: sig.fromUid,
            kind: 'answer',
            payload: JSON.stringify(answer),
          });
        } else if (sig.kind === 'answer') {
          if (pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(new RTCSessionDescription(parsed));
            await flushPendingIce(sig.fromUid, pc);
          }
        } else if (sig.kind === 'ice') {
          if (pc.remoteDescription && pc.remoteDescription.type) {
            await pc.addIceCandidate(new RTCIceCandidate(parsed));
          } else {
            const q = pendingIceRef.current.get(sig.fromUid) || [];
            q.push(parsed);
            pendingIceRef.current.set(sig.fromUid, q);
          }
        }
      } catch {
        // Transient WebRTC race — watchdog retries automatically
      } finally {
        if (dbDocId) {
          void deleteDoc(doc(db, 'world_rooms', activeRoomId, 'signals', dbDocId)).catch(() => {});
        }
      }
    },
    [
      activeRoomId,
      profile?.uid,
      getOrCreatePeer,
      attachLocalTracksToPeer,
      flushPendingIce,
      emitVoiceSignal,
      sendOfferToPeer,
    ],
  );

  // Connect microphone with echoCancellation + noiseSuppression + autoGainControl
  const requestAndConnectMic = useCallback(
    async (enableSending = true): Promise<boolean> => {
      if (!activeRoomId || !profile?.uid) return false;
      setVoiceError('');

      if (!navigator.mediaDevices?.getUserMedia) {
        setVoiceError('Aapke browser me Mic support available nahi hai.');
        return false;
      }

      // If stream already exists and tracks are live, just toggle track.enabled cleanly
      const existingTracks = localStreamRef.current?.getAudioTracks() || [];
      if (existingTracks.length > 0 && existingTracks.every((t) => t.readyState === 'live')) {
        existingTracks.forEach((t) => {
          t.enabled = enableSending;
        });
        setMicPermission('granted');
        setMicConnected(true);
        setMicOn(enableSending);
        await updateDoc(doc(db, 'world_rooms', activeRoomId, 'members', profile.uid), {
          micOn: enableSending,
        }).catch(() => {});
        // Ensure all peers have our audio track
        peersRef.current.forEach((pc) => attachLocalTracksToPeer(pc));
        const others = membersRef.current.filter((m) => m.uid !== profile.uid);
        for (const m of others) {
          const pc = peersRef.current.get(m.uid);
          if (!pc || (pc.connectionState !== 'connected' && pc.iceConnectionState !== 'connected')) {
            if (profile.uid > m.uid) {
              void sendOfferToPeer(m.uid);
            } else {
              void emitVoiceSignal({ toUid: m.uid, kind: 'ready' });
            }
          }
        }
        return true;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia(AUDIO_CONSTRAINTS);
        stream.getAudioTracks().forEach((t) => {
          t.enabled = enableSending;
        });
        localStreamRef.current = stream;
        attachAnalyser('local', stream);
        setMicPermission('granted');
        setMicConnected(true);
        setMicOn(enableSending);
        setVoiceError('');

        await updateDoc(doc(db, 'world_rooms', activeRoomId, 'members', profile.uid), {
          micOn: enableSending,
          isMuted: speakerMuted,
        }).catch(() => {});

        // Attach tracks to any existing peers & negotiate with ALL Duo/Trio/Squad members in parallel
        peersRef.current.forEach((pc) => attachLocalTracksToPeer(pc));

        const others = membersRef.current.filter((m) => m.uid !== profile.uid);
        await Promise.allSettled(
          others.map((m) =>
            profile.uid > m.uid
              ? sendOfferToPeer(m.uid)
              : emitVoiceSignal({ toUid: m.uid, kind: 'ready' }),
          ),
        );
        return true;
      } catch (err) {
        const e = err as { name?: string; message?: string };
        setMicConnected(false);
        setMicOn(false);
        if (e?.name === 'NotFoundError' || e?.name === 'DevicesNotFoundError') {
          setVoiceError('Is device me microphone nahi mila. Headset ya mic connect karke try karein.');
        } else if (e?.name === 'NotAllowedError' || e?.name === 'PermissionDeniedError') {
          setMicPermission('denied');
          setVoiceError('');
        } else {
          setVoiceError('Mic start nahi ho saka. Browser me Microphone Allow karke dubara click karein.');
        }
        return false;
      }
    },
    [
      activeRoomId,
      profile?.uid,
      speakerMuted,
      attachAnalyser,
      attachLocalTracksToPeer,
      sendOfferToPeer,
      emitVoiceSignal,
    ],
  );

  // Check live microphone permission status
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return;
    let mounted = true;
    navigator.permissions
      .query({ name: 'microphone' as PermissionName })
      .then((status) => {
        if (!mounted) return;
        setMicPermission(status.state as 'granted' | 'prompt' | 'denied');
        status.onchange = () => {
          if (mounted) {
            setMicPermission(status.state as 'granted' | 'prompt' | 'denied');
          }
        };
      })
      .catch(() => {
        if (mounted) setMicPermission('unknown');
      });
    return () => {
      mounted = false;
    };
  }, [activeTab]);

  // If 2+ users are in the room AND mic permission is already granted, connect audio automatically
  useEffect(() => {
    if (!activeRoomId || !profile?.uid || !room) return;
    if (members.length < 2) return;
    if (activeTab === 'voice' && micPermission === 'granted' && !localStreamRef.current) {
      void requestAndConnectMic(true);
    }
  }, [activeRoomId, profile?.uid, room, members.length, activeTab, micPermission, requestAndConnectMic]);

  // When a new member joins while we're connected, negotiate audio immediately
  useEffect(() => {
    if (!activeRoomId || !profile?.uid || !room) return;
    const otherUids = members.filter((m) => m.uid !== profile.uid).map((m) => m.uid);
    const otherSet = new Set(otherUids);

    // Clean up peers who left the room
    Array.from(peersRef.current.keys()).forEach((uid) => {
      if (!otherSet.has(uid)) {
        closePeer(uid);
      }
    });

    // If local mic is live, initiate or announce ready to any un-connected member
    if (!localStreamRef.current) return;
    otherUids.forEach((otherUid) => {
      const pc = peersRef.current.get(otherUid);
      const isLive =
        pc &&
        (pc.connectionState === 'connected' ||
          pc.connectionState === 'connecting' ||
          pc.iceConnectionState === 'connected' ||
          pc.iceConnectionState === 'checking');
      if (!isLive) {
        if (profile.uid > otherUid) {
          void sendOfferToPeer(otherUid);
        } else {
          void emitVoiceSignal({ toUid: otherUid, kind: 'ready' });
        }
      }
    });
  }, [members, activeRoomId, profile?.uid, room, closePeer, sendOfferToPeer, emitVoiceSignal]);

  // 3-SECOND AUTO-RECONNECT WATCHDOG when 2+ users are in the room & audio isn't connected
  useEffect(() => {
    if (!activeRoomId || !profile?.uid || members.length < 2) return;

    const timer = window.setInterval(() => {
      if (!localStreamRef.current && activeTab !== 'voice') return;
      const others = membersRef.current.filter((m) => m.uid !== profile.uid);
      if (others.length === 0) return;

      let needsRetry = false;
      for (const other of others) {
        const pc = peersRef.current.get(other.uid);
        const hasRemoteAudio = Boolean(remoteStreamsRef.current[other.uid]);
        const connected =
          hasRemoteAudio &&
          pc &&
          (pc.connectionState === 'connected' ||
            pc.iceConnectionState === 'connected' ||
            pc.iceConnectionState === 'completed');

        if (!connected) {
          needsRetry = true;
          const stale =
            !pc ||
            pc.connectionState === 'failed' ||
            pc.connectionState === 'disconnected' ||
            pc.connectionState === 'closed' ||
            pc.iceConnectionState === 'failed' ||
            pc.iceConnectionState === 'disconnected';

          if (profile.uid > other.uid) {
            void sendOfferToPeer(other.uid, stale);
          } else {
            void emitVoiceSignal({ toUid: other.uid, kind: 'ready' });
          }
        }
      }
      setReconnecting(needsRetry && Boolean(localStreamRef.current));
    }, 3000);

    return () => window.clearInterval(timer);
  }, [activeRoomId, profile?.uid, members.length, activeTab, sendOfferToPeer, emitVoiceSignal]);

  // Real-time speaking detector (animates Mic icon when someone speaks)
  useEffect(() => {
    if (!activeRoomId || !profile?.uid) return;
    const interval = window.setInterval(() => {
      const next: Record<string, boolean> = {};
      let localSpeaking = false;

      analysersRef.current.forEach((entry, key) => {
        entry.analyser.getByteTimeDomainData(entry.data);
        let sumSq = 0;
        for (let i = 0; i < entry.data.length; i += 1) {
          const norm = (entry.data[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / entry.data.length);
        const isLoud = rms > 0.035;

        if (key === 'local') {
          localSpeaking = isLoud && micOnRef.current;
          next[profile.uid] = localSpeaking;
        } else if (key.startsWith('remote:')) {
          const uid = key.slice('remote:'.length);
          next[uid] = isLoud;
        }
      });

      setSpeakingMap((prev) => {
        let changed = false;
        const merged = { ...prev };
        Object.entries(next).forEach(([uid, val]) => {
          if (merged[uid] !== val) {
            merged[uid] = val;
            changed = true;
          }
        });
        return changed ? merged : prev;
      });

      if (lastSpeakingSentRef.current !== localSpeaking) {
        lastSpeakingSentRef.current = localSpeaking;
        void emitVoiceSignal({ kind: 'speaking', speaking: localSpeaking });
      }
    }, 120);

    return () => window.clearInterval(interval);
  }, [activeRoomId, profile?.uid, emitVoiceSignal]);

  // Realtime Broadcast + DB fallback signaling listeners
  useEffect(() => {
    if (!activeRoomId || !profile?.uid) return;
    if (!room?.memberIds?.includes(profile.uid)) return;

    let cancelled = false;
    let removeBroadcast: (() => void) | null = null;

    // 1. Supabase Realtime Broadcast channel (instant WebRTC handshake)
    void ensureSupabase()
      .then((sb) => {
        if (cancelled) return;
        const channel = sb
          .channel(`starkar:voice:${activeRoomId}`, {
            config: { broadcast: { self: false } },
          })
          .on('broadcast', { event: 'voice' }, ({ payload }) => {
            void handleIncomingSignal(payload as BroadcastVoicePayload);
          })
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') {
              voiceChannelRef.current = channel;
              // Announce presence on voice signaling channel immediately
              void emitVoiceSignal({ kind: 'ready' });
            }
          });

        removeBroadcast = () => {
          voiceChannelRef.current = null;
          void sb.removeChannel(channel);
        };
      })
      .catch(() => {});

    // 2. DB table fallback signaling
    const q = query(
      collection(db, 'world_rooms', activeRoomId, 'signals'),
      where('toUid', '==', profile.uid),
    );
    const unsubDb = onSnapshot(
      q,
      (snap) => {
        snap.docChanges().forEach((change) => {
          if (change.type !== 'added') return;
          const sigId = change.doc.id;
          const sig = change.doc.data() as WorldRoomSignal & { clientSigId?: string };
          void handleIncomingSignal(
            {
              fromUid: sig.fromUid,
              toUid: sig.toUid,
              kind: sig.kind,
              payload: sig.payload,
              signalId: sig.clientSigId || sigId,
            },
            sigId,
          );
        });
      },
      () => {},
    );

    return () => {
      cancelled = true;
      unsubDb();
      removeBroadcast?.();
    };
  }, [activeRoomId, profile?.uid, room?.memberIds, handleIncomingSignal, emitVoiceSignal]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  useEffect(() => {
    if (!roomNotice) return;
    const t = window.setTimeout(() => setRoomNotice(''), 3000);
    return () => window.clearTimeout(t);
  }, [roomNotice]);

  // Listen to active room, members, and messages
  useEffect(() => {
    if (!activeRoomId || !profile?.uid) {
      setRoom(null);
      setMembers([]);
      setMessages([]);
      return;
    }

    const roomUnsub = onSnapshot(
      doc(db, 'world_rooms', activeRoomId),
      (snap) => {
        if (!snap.exists()) {
          void stopVoice(false);
          setRoomNotice('Room band ho gaya hai.');
          onChangeRoom(null);
          return;
        }
        const data = { ...(snap.data() as WorldRoom), id: snap.id };
        if (data.status === 'closed') {
          void stopVoice(false);
          setRoomNotice('Leader ne room band kar diya.');
          onChangeRoom(null);
          return;
        }
        if (data.kickedIds?.includes(profile.uid)) {
          void stopVoice(false);
          setRoomNotice('Leader ne aapko group se nikal diya.');
          onChangeRoom(null);
          return;
        }
        setRoom(data);
      },
      () => {
        setRoomNotice('Room connection error.');
      },
    );

    const membersUnsub = onSnapshot(
      collection(db, 'world_rooms', activeRoomId, 'members'),
      (snap) => {
        const list: WorldRoomMember[] = [];
        snap.forEach((d) => {
          list.push(d.data() as WorldRoomMember);
        });
        setMembers(list);
      },
      () => {},
    );

    const msgsUnsub = onSnapshot(
      query(
        collection(db, 'world_rooms', activeRoomId, 'messages'),
        orderBy('createdAt', 'asc'),
        limit(100),
      ),
      (snap) => {
        const list: WorldRoomMessage[] = [];
        snap.forEach((d) => {
          list.push({ ...(d.data() as WorldRoomMessage), id: d.id });
        });
        setMessages(list);
      },
      () => {},
    );

    return () => {
      roomUnsub();
      membersUnsub();
      msgsUnsub();
    };
  }, [activeRoomId, profile?.uid, onChangeRoom, stopVoice]);

  // Check follow status for other room members
  useEffect(() => {
    if (!profile?.uid || members.length === 0) return;
    let cancelled = false;
    const checkFollows = async () => {
      const others = members.filter((m) => m.uid !== profile.uid);
      const next: Record<string, boolean> = {};
      await Promise.all(
        others.map(async (m) => {
          try {
            const snap = await getDoc(doc(db, 'follows', `${profile.uid}_${m.uid}`));
            next[m.uid] = snap.exists();
          } catch {
            next[m.uid] = false;
          }
        }),
      );
      if (!cancelled) setFollowingMap(next);
    };
    void checkFollows();
    return () => {
      cancelled = true;
    };
  }, [members, profile?.uid]);

  // Clicking "MIC / VOICE CHAT" tab immediately requests Mic permission inside the user gesture
  const handleOpenVoiceTab = () => {
    setActiveTab('voice');
    if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
      void audioContextRef.current.resume().catch(() => {});
    }
    if (!localStreamRef.current) {
      void requestAndConnectMic(true);
    } else {
      // Ensure peer connections are live when returning to Voice tab
      const others = membersRef.current.filter((m) => m.uid !== profile?.uid);
      others.forEach((m) => {
        const pc = peersRef.current.get(m.uid);
        if (!pc || pc.connectionState !== 'connected') {
          if (profile?.uid && profile.uid > m.uid) {
            void sendOfferToPeer(m.uid);
          } else {
            void emitVoiceSignal({ toUid: m.uid, kind: 'ready' });
          }
        }
      });
    }
  };

  // Button 1: Mic ON / OFF — keeps WebRTC peer connection ALIVE (just pauses outgoing mic track)
  const handleToggleMic = async () => {
    if (!activeRoomId || !profile?.uid) return;
    setVoiceError('');
    if (!localStreamRef.current) {
      await requestAndConnectMic(true);
      return;
    }
    const nextMicOn = !micOn;
    localStreamRef.current.getAudioTracks().forEach((track) => {
      track.enabled = nextMicOn;
    });
    setMicOn(nextMicOn);
    await updateDoc(doc(db, 'world_rooms', activeRoomId, 'members', profile.uid), {
      micOn: nextMicOn,
    }).catch(() => {});
    if (!nextMicOn) {
      setSpeakingMap((prev) => ({ ...prev, [profile.uid]: false }));
      void emitVoiceSignal({ kind: 'speaking', speaking: false });
    }
  };

  // Button 2: Speaker Mute / Unmute — independent from Mic ON/OFF
  const handleToggleSpeaker = async () => {
    const nextMuted = !speakerMuted;
    setSpeakerMuted(nextMuted);
    if (!nextMuted && audioContextRef.current && audioContextRef.current.state === 'suspended') {
      void audioContextRef.current.resume().catch(() => {});
    }
    if (activeRoomId && profile?.uid) {
      await updateDoc(doc(db, 'world_rooms', activeRoomId, 'members', profile.uid), {
        isMuted: nextMuted,
      }).catch(() => {});
    }
  };

  // Manual reconnect trigger
  const handleForceReconnect = async () => {
    if (!activeRoomId || !profile?.uid) return;
    setReconnecting(true);
    setVoiceError('');
    if (!localStreamRef.current) {
      await requestAndConnectMic(true);
    }
    const others = membersRef.current.filter((m) => m.uid !== profile.uid);
    await Promise.allSettled(others.map((m) => sendOfferToPeer(m.uid, true)));
    window.setTimeout(() => setReconnecting(false), 3000);
  };

  // Cooldown timer tick (15s -> 14s -> ... -> 0)
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldownSec > 0]);

  // Close 3-dot member menu when clicking outside
  useEffect(() => {
    if (!openMenuUid) return;
    const handleClick = () => setOpenMenuUid(null);
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [openMenuUid]);

  // Helper to post a centered system message inside the active room
  const postSystemMessage = useCallback(
    async (roomId: string, text: string) => {
      await addDoc(collection(db, 'world_rooms', roomId, 'messages'), {
        senderId: 'system',
        senderName: 'STARKAR',
        senderUsername: 'system',
        text: text.slice(0, 300),
        messageType: 'system',
        isSystem: true,
        createdAt: serverTimestamp(),
      }).catch(() => {});
    },
    [],
  );

  // Helper: earliest-joined member (stable order for auto-leader election)
  const getJoinedMs = (m: WorldRoomMember): number => {
    const ts = m.joinedAt;
    if (ts && typeof ts.toMillis === 'function') return ts.toMillis();
    return 0;
  };

  // Auto-exit any member offline for 10s + auto-transfer Leader to earliest joined remaining user
  useEffect(() => {
    if (!activeRoomId || !room || !profile?.uid || members.length === 0) return;

    const tick = window.setInterval(() => {
      const now = Date.now();
      const memberSet = new Set(members.map((m) => m.uid));

      // Clear refs for users who left
      offlineSinceRef.current.forEach((_ts, uid) => {
        if (!memberSet.has(uid)) {
          offlineSinceRef.current.delete(uid);
          handlingExitRef.current.delete(uid);
        }
      });

      members.forEach((m) => {
        if (m.uid === profile.uid) {
          offlineSinceRef.current.delete(m.uid);
          return;
        }
        const entry = presenceMap[m.uid];
        const joinedMs = getJoinedMs(m);
        // Never remove a brand-new member whose first presence heartbeat may still be in flight
        if (joinedMs > 0 && now - joinedMs < 12_000) {
          offlineSinceRef.current.delete(m.uid);
          return;
        }
        if (entry && entry.is_online === false) {
          if (!offlineSinceRef.current.has(m.uid)) {
            offlineSinceRef.current.set(m.uid, now);
          }
        } else if (entry && entry.is_online === true) {
          offlineSinceRef.current.delete(m.uid);
          handlingExitRef.current.delete(m.uid);
        }
      });

      // Deterministic single executor among remaining online members to prevent duplicate updates
      const onlineRemaining = members
        .filter((m) => {
          if (m.uid === profile.uid) return true;
          const entry = presenceMap[m.uid];
          return !entry || entry.is_online !== false;
        })
        .sort((a, b) => {
          const da = getJoinedMs(a);
          const dbMs = getJoinedMs(b);
          if (da && dbMs && da !== dbMs) return da - dbMs;
          return a.uid.localeCompare(b.uid);
        });

      if (onlineRemaining[0]?.uid !== profile.uid) return;

      members.forEach((m) => {
        if (m.uid === profile.uid) return;
        const offlineSince = offlineSinceRef.current.get(m.uid);
        if (!offlineSince || now - offlineSince < AUTO_EXIT_TIMEOUT_MS) return;
        if (handlingExitRef.current.has(m.uid)) return;
        handlingExitRef.current.add(m.uid);

        void (async () => {
          try {
            const othersLeft = members
              .filter((x) => x.uid !== m.uid)
              .sort((a, b) => {
                const da = getJoinedMs(a);
                const dbMs = getJoinedMs(b);
                if (da && dbMs && da !== dbMs) return da - dbMs;
                return a.uid.localeCompare(b.uid);
              });

            const wasLeader = room.leaderId === m.uid;
            const nextLeader = wasLeader && othersLeft.length > 0 ? othersLeft[0] : null;

            await updateDoc(doc(db, 'world_rooms', activeRoomId), {
              memberIds: arrayRemove(m.uid),
              ...(nextLeader ? { leaderId: nextLeader.uid } : {}),
              updatedAt: serverTimestamp(),
            });
            await deleteDoc(doc(db, 'world_rooms', activeRoomId, 'members', m.uid)).catch(() => {});
            closePeer(m.uid);

            if (nextLeader) {
              await postSystemMessage(
                activeRoomId,
                `Leader Exit Ho Gaya, Ab ${nextLeader.displayName} Naya Leader Hai`,
              );
            } else {
              await postSystemMessage(activeRoomId, `${m.displayName} Group Se Exit Ho Gaye`);
            }
          } catch {
            handlingExitRef.current.delete(m.uid);
          }
        })();
      });
    }, 1000);

    return () => window.clearInterval(tick);
  }, [activeRoomId, room, members, profile?.uid, presenceMap, closePeer, postSystemMessage]);

  // Send World Request & open Group Room as Leader (30s expiry + 15s cooldown)
  const handleCreateWorldRequest = async () => {
    if (!profile?.uid || cooldownSec > 0) return;
    setLobbyError('');
    setCreating(true);
    try {
      const option = MODE_OPTIONS.find((o) => o.mode === selectedMode) || MODE_OPTIONS[0];
      const roomRef = doc(collection(db, 'world_rooms'));
      const roomId = roomRef.id;

      await setDoc(roomRef, {
        leaderId: profile.uid,
        mode: option.mode,
        maxMembers: option.maxMembers,
        memberIds: [profile.uid],
        kickedIds: [],
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'world_rooms', roomId, 'members', profile.uid), {
        uid: profile.uid,
        displayName: (profile.displayName || 'Creator').slice(0, 60),
        username: (profile.username || 'user').slice(0, 30),
        avatarUrl: profile.avatarUrl || '',
        isMuted: false,
        micOn: false,
        joinedAt: serverTimestamp(),
      });

      const expiresAt = new Date(Date.now() + WORLD_REQUEST_TTL_MS).toISOString();
      await addDoc(collection(db, 'world_requests'), {
        roomId,
        leaderId: profile.uid,
        senderId: profile.uid,
        senderName: (profile.displayName || 'Creator').slice(0, 60),
        senderUsername: (profile.username || 'user').slice(0, 30),
        senderAvatarUrl: profile.avatarUrl || '',
        mode: option.mode,
        maxMembers: option.maxMembers,
        scope: 'world',
        acceptedBy: [profile.uid],
        rejectedBy: [],
        status: 'open',
        expiresAt,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      setCooldownSec(WORLD_REQUEST_COOLDOWN_SEC);
      onChangeRoom(roomId);
    } catch {
      setLobbyError('World Request send nahi ho saka. Kripya dubara try karein.');
    } finally {
      setCreating(false);
    }
  };

  // Leader can re-send World Request inside active room whenever empty slot exists (15s cooldown)
  const handleSendRoomWorldRequest = async () => {
    if (!activeRoomId || !room || !profile?.uid || !isLeader) return;
    if (members.length >= room.maxMembers) {
      setRoomNotice('Room abhi full hai. Pehle jagah khali hone par request bhejein.');
      return;
    }
    if (cooldownSec > 0 || sendingRoomRequest) return;

    setSendingRoomRequest(true);
    try {
      const expiresAt = new Date(Date.now() + WORLD_REQUEST_TTL_MS).toISOString();
      await addDoc(collection(db, 'world_requests'), {
        roomId: activeRoomId,
        leaderId: profile.uid,
        senderId: profile.uid,
        senderName: (profile.displayName || 'Creator').slice(0, 60),
        senderUsername: (profile.username || 'user').slice(0, 30),
        senderAvatarUrl: profile.avatarUrl || '',
        mode: room.mode,
        maxMembers: room.maxMembers,
        scope: 'world',
        acceptedBy: [...(room.memberIds || [profile.uid])],
        rejectedBy: [],
        status: 'open',
        expiresAt,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setCooldownSec(WORLD_REQUEST_COOLDOWN_SEC);
      setRoomNotice('World Request sabko bhej di gayi (30s me expire hogi).');
    } catch {
      setRoomNotice('World Request send nahi ho saki.');
    } finally {
      setSendingRoomRequest(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRoomId || !profile?.uid) return;
    const text = chatText.trim();
    if (!text) return;
    setSendingMsg(true);
    try {
      await addDoc(collection(db, 'world_rooms', activeRoomId, 'messages'), {
        senderId: profile.uid,
        senderName: (profile.displayName || 'Creator').slice(0, 60),
        senderUsername: (profile.username || 'user').slice(0, 30),
        senderAvatarUrl: profile.avatarUrl || '',
        text: text.slice(0, 1000),
        messageType: 'text',
        isSystem: false,
        createdAt: serverTimestamp(),
      });
      setChatText('');
      setShowEmoji(false);
    } catch {
      setRoomNotice('Message send nahi ho saka.');
    } finally {
      setSendingMsg(false);
    }
  };

  const handleSendGif = async (gifId: string, label: string) => {
    if (!activeRoomId || !profile?.uid) return;
    setShowEmoji(false);
    try {
      await addDoc(collection(db, 'world_rooms', activeRoomId, 'messages'), {
        senderId: profile.uid,
        senderName: (profile.displayName || 'Creator').slice(0, 60),
        senderUsername: (profile.username || 'user').slice(0, 30),
        senderAvatarUrl: profile.avatarUrl || '',
        text: `[GIF] ${label}`,
        messageType: 'gif',
        gifId,
        isSystem: false,
        createdAt: serverTimestamp(),
      });
    } catch {
      setRoomNotice('GIF send nahi ho saka.');
    }
  };

  const handleSendSticker = async (stickerId: string, label: string) => {
    if (!activeRoomId || !profile?.uid) return;
    setShowEmoji(false);
    try {
      await addDoc(collection(db, 'world_rooms', activeRoomId, 'messages'), {
        senderId: profile.uid,
        senderName: (profile.displayName || 'Creator').slice(0, 60),
        senderUsername: (profile.username || 'user').slice(0, 30),
        senderAvatarUrl: profile.avatarUrl || '',
        text: label,
        messageType: 'sticker',
        stickerId,
        isSystem: false,
        createdAt: serverTimestamp(),
      });
    } catch {
      setRoomNotice('Sticker send nahi ho saka.');
    }
  };

  // Manual Leader Transfer ("Leader Banao") — strictly one leader at a time
  const handleTransferLeader = async (target: WorldRoomMember) => {
    if (!activeRoomId || !room || !isLeader || target.uid === profile?.uid) return;
    setOpenMenuUid(null);
    try {
      await updateDoc(doc(db, 'world_rooms', activeRoomId), {
        leaderId: target.uid,
        updatedAt: serverTimestamp(),
      });
      await postSystemMessage(activeRoomId, `${target.displayName} Ab Naye Leader Hain`);
      setRoomNotice(`${target.displayName} ko Leader bana diya gaya.`);
    } catch {
      setRoomNotice('Leader transfer nahi ho saka.');
    }
  };

  const handleKick = async (targetUid: string) => {
    if (!activeRoomId || !room || !isLeader || targetUid === profile?.uid) return;
    setOpenMenuUid(null);
    const kicked = members.find((m) => m.uid === targetUid);
    try {
      await updateDoc(doc(db, 'world_rooms', activeRoomId), {
        memberIds: arrayRemove(targetUid),
        kickedIds: arrayUnion(targetUid),
        updatedAt: serverTimestamp(),
      });
      await deleteDoc(doc(db, 'world_rooms', activeRoomId, 'members', targetUid)).catch(() => {});
      closePeer(targetUid);
      if (kicked) {
        await postSystemMessage(activeRoomId, `${kicked.displayName} ko group se remove kiya gaya`);
      }
      setRoomNotice('Member ko group se nikal diya gaya.');
    } catch {
      setRoomNotice('Kick failed. Dubara try karein.');
    }
  };

  const handleToggleFollow = async (target: WorldRoomMember) => {
    if (!profile?.uid || target.uid === profile.uid) return;
    setFollowBusy(target.uid);
    const followRef = doc(db, 'follows', `${profile.uid}_${target.uid}`);
    const already = Boolean(followingMap[target.uid]);
    try {
      if (already) {
        await deleteDoc(followRef);
        await updateDoc(doc(db, 'profiles', profile.uid), {
          followingCount: increment(-1),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        await updateDoc(doc(db, 'profiles', target.uid), {
          followersCount: increment(-1),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        setFollowingMap((prev) => ({ ...prev, [target.uid]: false }));
      } else {
        await setDoc(followRef, {
          followerId: profile.uid,
          followingId: target.uid,
          status: 'active',
          createdAt: serverTimestamp(),
        });
        await updateDoc(doc(db, 'profiles', profile.uid), {
          followingCount: increment(1),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        await updateDoc(doc(db, 'profiles', target.uid), {
          followersCount: increment(1),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        await addDoc(collection(db, 'notifications'), {
          recipientId: target.uid,
          actorId: profile.uid,
          actorName: (profile.displayName || 'Creator').slice(0, 60),
          type: 'follow',
          message: `${profile.displayName || 'Someone'} started following you from World Request.`,
          isRead: false,
          createdAt: serverTimestamp(),
        }).catch(() => {});
        setFollowingMap((prev) => ({ ...prev, [target.uid]: true }));
      }
    } catch {
      setRoomNotice('Follow action update nahi ho saka.');
    } finally {
      setFollowBusy(null);
    }
  };

  // Voluntary leave: if Leader leaves while others remain, transfer leadership instead of closing room
  const handleLeaveOrClose = async (forceClose = false) => {
    if (!activeRoomId || !profile?.uid) return;
    await stopVoice(false);
    try {
      if (isLeader && forceClose) {
        await updateDoc(doc(db, 'world_rooms', activeRoomId), {
          status: 'closed',
          updatedAt: serverTimestamp(),
        });
      } else if (isLeader) {
        const remaining = members
          .filter((m) => m.uid !== profile.uid)
          .sort((a, b) => {
            const da = getJoinedMs(a);
            const dbMs = getJoinedMs(b);
            if (da && dbMs && da !== dbMs) return da - dbMs;
            return a.uid.localeCompare(b.uid);
          });
        if (remaining.length > 0) {
          const nextLeader = remaining[0];
          await updateDoc(doc(db, 'world_rooms', activeRoomId), {
            leaderId: nextLeader.uid,
            memberIds: arrayRemove(profile.uid),
            updatedAt: serverTimestamp(),
          });
          await deleteDoc(doc(db, 'world_rooms', activeRoomId, 'members', profile.uid)).catch(() => {});
          await postSystemMessage(
            activeRoomId,
            `Leader Exit Ho Gaya, Ab ${nextLeader.displayName} Naya Leader Hai`,
          );
        } else {
          await updateDoc(doc(db, 'world_rooms', activeRoomId), {
            status: 'closed',
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        await updateDoc(doc(db, 'world_rooms', activeRoomId), {
          memberIds: arrayRemove(profile.uid),
          updatedAt: serverTimestamp(),
        });
        await deleteDoc(doc(db, 'world_rooms', activeRoomId, 'members', profile.uid)).catch(() => {});
        await postSystemMessage(
          activeRoomId,
          `${profile.displayName || 'Member'} Group Se Exit Ho Gaye`,
        );
      }
    } catch {
      // Ignore cleanup errors
    } finally {
      onChangeRoom(null);
    }
  };

  // Load online followers for Invite modal (available to ALL room members)
  const openInviteModal = async () => {
    if (!profile?.uid || !room) return;
    setShowInviteModal(true);
    setLoadingFollowers(true);
    try {
      const followersSnap = await getDocs(
        query(
          collection(db, 'follows'),
          where('followingId', '==', profile.uid),
          limit(50),
        ),
      );
      const followerIds = new Set<string>();
      followersSnap.forEach((d) => {
        const fid = d.data()?.followerId as string | undefined;
        if (fid && !room.memberIds?.includes(fid)) followerIds.add(fid);
      });

      const profilesPresence = await fetchProfilesPresenceOnce();
      const cutoff = Date.now() - ONLINE_TIMEOUT_MS;
      const list: PresenceDoc[] = [];
      Object.values(profilesPresence).forEach((p) => {
        if (
          p.is_online === true &&
          followerIds.has(p.uid) &&
          p.last_seen >= cutoff &&
          p.showActivityStatus !== false
        ) {
          list.push({
            uid: p.uid,
            displayName: p.displayName || 'Creator',
            username: p.username || 'user',
            avatarUrl: p.avatarUrl || '',
            isOnline: true,
            is_online: true,
            last_seen: new Date(p.last_seen).toISOString(),
            showActivityStatus: p.showActivityStatus,
          });
        }
      });
      setOnlineFollowers(list);
    } catch {
      setOnlineFollowers([]);
    } finally {
      setLoadingFollowers(false);
    }
  };

  const handleInviteFollower = async (target: PresenceDoc) => {
    if (!profile?.uid || !room || !activeRoomId) return;
    try {
      const expiresAt = new Date(Date.now() + 2 * 60 * 1000).toISOString();
      await addDoc(collection(db, 'world_requests'), {
        roomId: activeRoomId,
        leaderId: room.leaderId,
        senderId: profile.uid,
        senderName: (profile.displayName || 'Creator').slice(0, 60),
        senderUsername: (profile.username || 'user').slice(0, 30),
        senderAvatarUrl: profile.avatarUrl || '',
        mode: room.mode,
        maxMembers: room.maxMembers,
        scope: 'invite',
        targetUserIds: [target.uid],
        acceptedBy: [],
        rejectedBy: [],
        status: 'open',
        expiresAt,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setInvitedUids((prev) => {
        const next = new Set(prev);
        next.add(target.uid);
        return next;
      });
    } catch {
      setRoomNotice('Invite bheja nahi ja saka.');
    }
  };

  const sortedMembers = useMemo(() => {
    if (!room) return members;
    return [...members].sort((a, b) => {
      if (a.uid === room.leaderId) return -1;
      if (b.uid === room.leaderId) return 1;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [members, room]);

  // Deterministic color map per room user (User 1 = Blue, User 2 = Green, User 3 = Yellow, User 4 = Purple)
  const memberColorMap = useMemo(() => {
    const ordered = [...members].sort((a, b) => {
      const da = getJoinedMs(a);
      const dbMs = getJoinedMs(b);
      if (da && dbMs && da !== dbMs) return da - dbMs;
      return a.uid.localeCompare(b.uid);
    });
    const map: Record<string, string> = {};
    ordered.forEach((m, idx) => {
      map[m.uid] = USER_COLOR_CLASSES[idx % USER_COLOR_CLASSES.length];
    });
    return map;
  }, [members]);

  const memberById = useMemo(() => {
    const map: Record<string, WorldRoomMember> = {};
    members.forEach((m) => {
      map[m.uid] = m;
    });
    return map;
  }, [members]);

  // Real active audio connection count: self (when mic connected) + connected remote peers
  const activeAudioConnections = (micConnected ? 1 : 0) + connectedPeerIds.length;
  const hasEmptySlot = Boolean(room && sortedMembers.length < room.maxMembers);

  // ── Lobby View ─────────────────────────────────────────────────────────────
  if (!activeRoomId || !room) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-8 lg:py-12">
        <div className="text-center mb-8">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-[#C9A24B]/12 border border-[#C9A24B]/35 text-[#B38728] dark:text-[#E7C97A] flex items-center justify-center">
            <FourFriendsIcon className="w-9 h-9" />
          </div>
          <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight mb-2">
            World Request
          </h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Group size choose karein aur sare online users ko live request bhejein.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 mb-7">
          {MODE_OPTIONS.map((opt) => {
            const active = selectedMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                onClick={() => setSelectedMode(opt.mode)}
                className={`p-5 rounded-2xl border text-center transition-all ${
                  active
                    ? 'border-[#C9A24B] bg-[#C9A24B]/12 shadow-lg shadow-[#C9A24B]/10'
                    : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#111115] hover:border-[#C9A24B]/50'
                }`}
              >
                <div
                  className={`w-11 h-11 mx-auto mb-3 rounded-xl flex items-center justify-center ${
                    active
                      ? 'gold-gradient-bg text-[#09090B]'
                      : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
                  }`}
                >
                  <Users className="w-5 h-5" />
                </div>
                <p className="text-lg font-bold tracking-wide">{opt.title}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                  {opt.subtitle}
                </p>
              </button>
            );
          })}
        </div>

        {(lobbyError || roomNotice) && (
          <p className="mb-4 text-xs text-center text-[#B38728] dark:text-[#E7C97A] bg-[#C9A24B]/10 border border-[#C9A24B]/30 rounded-xl px-4 py-2.5">
            {lobbyError || roomNotice}
          </p>
        )}

        <button
          type="button"
          disabled={creating || cooldownSec > 0}
          onClick={() => void handleCreateWorldRequest()}
          className="w-full h-12 rounded-xl gold-gradient-bg text-[#09090B] text-sm font-bold tracking-wide flex items-center justify-center gap-2 hover:opacity-95 disabled:opacity-60 transition-opacity"
        >
          <FourFriendsIcon className="w-5 h-5" />
          {creating
            ? 'Sending Request...'
            : cooldownSec > 0
              ? `Wait ${cooldownSec}s`
              : 'Send World Request'}
        </button>
      </div>
    );
  }

  // ── Active Group Room View ─────────────────────────────────────────────────
  return (
    <div className="max-w-4xl mx-auto px-4 py-5 lg:py-7 space-y-5">
      {/* Hidden audio elements for remote WebRTC peers (speakerMuted is independent from micOn) */}
      {Object.entries(remoteStreams).map(([uid, stream]) => (
        <RemoteAudio
          key={uid}
          stream={stream}
          muted={speakerMuted}
          onAutoplayBlocked={setAutoplayBlocked}
        />
      ))}

      {/* Room Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white dark:bg-[#111115] border border-neutral-200 dark:border-neutral-800 px-4 py-3.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#C9A24B]/15 text-[#B38728] dark:text-[#E7C97A] flex items-center justify-center shrink-0">
            <FourFriendsIcon className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold uppercase tracking-wide">
                {room.mode} Room
              </h1>
              <span className="text-xs font-mono text-neutral-500">
                {sortedMembers.length}/{room.maxMembers}
              </span>
            </div>
            <p className="text-xs text-neutral-500 truncate">
              {isLeader ? 'You are the Group Leader' : 'Group Voice & Text Chat'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isLeader && hasEmptySlot && (
            <button
              type="button"
              disabled={cooldownSec > 0 || sendingRoomRequest}
              onClick={() => void handleSendRoomWorldRequest()}
              className="h-9 px-3 rounded-lg gold-gradient-bg text-[#09090B] text-xs font-bold flex items-center gap-1.5 hover:opacity-95 disabled:opacity-60 transition-opacity tabular-nums"
            >
              <Radio className="w-3.5 h-3.5" />
              {cooldownSec > 0
                ? `${cooldownSec}s`
                : sendingRoomRequest
                  ? 'Sending…'
                  : 'World Request'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void openInviteModal()}
            className="h-9 px-3 rounded-lg border border-[#C9A24B]/50 text-[#9B731E] dark:text-[#E7C97A] text-xs font-semibold flex items-center gap-1.5 hover:bg-[#C9A24B]/10 transition-colors"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Invite Followers
          </button>
          <button
            type="button"
            onClick={() => void handleLeaveOrClose(false)}
            className="h-9 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs font-semibold flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Leave
          </button>
          {isLeader && (
            <button
              type="button"
              onClick={() => void handleLeaveOrClose(true)}
              className="h-9 px-3 rounded-lg border border-red-500/40 text-red-600 dark:text-red-400 text-xs font-semibold flex items-center gap-1.5 hover:bg-red-500/10 transition-colors"
            >
              End Room
            </button>
          )}
        </div>
      </div>

      {roomNotice && (
        <div className="text-xs text-center text-[#9B731E] dark:text-[#E7C97A] bg-[#C9A24B]/10 border border-[#C9A24B]/30 rounded-xl px-3.5 py-2">
          {roomNotice}
        </div>
      )}

      {/* Members Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {sortedMembers.map((member) => {
          const memberIsLeader = member.uid === room.leaderId;
          const isMe = member.uid === profile?.uid;
          const isFollowing = Boolean(followingMap[member.uid]);
          const memberMicOn = isMe ? micOn : Boolean(member.micOn);
          const memberSpeakerMuted = isMe ? speakerMuted : Boolean(member.isMuted);
          const isSpeaking = Boolean(speakingMap[member.uid]) && memberMicOn;
          const isPeerAudioLive = isMe ? micConnected : connectedPeerIds.includes(member.uid);

          return (
            <div
              key={member.uid}
              className={`rounded-2xl bg-white dark:bg-[#111115] border p-3.5 flex items-center justify-between gap-3 transition-colors ${
                isSpeaking
                  ? 'border-emerald-500 shadow-sm shadow-emerald-500/20'
                  : 'border-neutral-200 dark:border-neutral-800'
              }`}
            >
              <button
                type="button"
                onClick={() => onViewProfile?.(member.uid)}
                className="flex items-center gap-3 min-w-0 flex-1 text-left"
              >
                <div className="relative shrink-0">
                  <Avatar
                    src={member.avatarUrl}
                    name={member.displayName}
                    size="md"
                    hasStoryRing={memberMicOn}
                  />
                  {isSpeaking && (
                    <span className="absolute -inset-1 rounded-full border-2 border-emerald-500 animate-ping pointer-events-none" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="text-sm font-semibold truncate">{member.displayName}</p>
                    {memberMicOn ? (
                      <Mic
                        className={`w-3.5 h-3.5 text-emerald-500 shrink-0 ${
                          isSpeaking ? 'animate-bounce scale-110' : ''
                        }`}
                      />
                    ) : (
                      <MicOff className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                    )}
                    {memberIsLeader && (
                      <span
                        title="Group Leader"
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#C9A24B]/15 text-[#9B731E] dark:text-[#E7C97A] text-[10px] font-bold shrink-0"
                      >
                        <Crown className="w-3 h-3" />
                        Leader
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-neutral-500 flex-wrap">
                    <span className="truncate">@{member.username}</span>
                    <span>·</span>
                    <span className={memberMicOn ? 'text-emerald-500 font-medium' : 'text-neutral-400'}>
                      {isSpeaking ? 'Speaking…' : memberMicOn ? 'Mic On' : 'Mic Off'}
                    </span>
                    {isPeerAudioLive && !memberMicOn && (
                      <span className="text-[10px] text-neutral-400">(Connected)</span>
                    )}
                    {memberSpeakerMuted && (
                      <span className="inline-flex items-center gap-0.5 text-amber-500">
                        <VolumeX className="w-3 h-3" />
                      </span>
                    )}
                  </div>
                </div>
              </button>

              {!isMe && (
                <div className="flex items-center gap-1.5 shrink-0 relative">
                  <button
                    type="button"
                    disabled={followBusy === member.uid}
                    onClick={() => void handleToggleFollow(member)}
                    className={`h-8 px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1 transition-colors ${
                      isFollowing
                        ? 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
                        : 'gold-gradient-bg text-[#09090B]'
                    }`}
                  >
                    {isFollowing ? (
                      <>
                        <UserCheck className="w-3.5 h-3.5" />
                        Following
                      </>
                    ) : (
                      <>
                        <UserPlus className="w-3.5 h-3.5" />
                        Follow
                      </>
                    )}
                  </button>
                  {isLeader && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenMenuUid((prev) => (prev === member.uid ? null : member.uid));
                        }}
                        aria-label="Member options"
                        className="h-8 w-8 rounded-lg border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 flex items-center justify-center hover:border-[#C9A24B]"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>
                      {openMenuUid === member.uid && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute right-0 top-9 z-30 w-40 rounded-xl bg-white dark:bg-[#17171D] border border-neutral-200 dark:border-neutral-700 shadow-2xl overflow-hidden py-1"
                        >
                          <button
                            type="button"
                            onClick={() => void handleTransferLeader(member)}
                            className="w-full px-3 py-2 text-left text-xs font-semibold text-[#9B731E] dark:text-[#E7C97A] hover:bg-[#C9A24B]/10 flex items-center gap-2"
                          >
                            <Crown className="w-3.5 h-3.5" />
                            Leader Banao
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleKick(member.uid)}
                            className="w-full px-3 py-2 text-left text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-500/10 flex items-center gap-2"
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                            Kick Member
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {/* Empty waiting slots */}
        {Array.from({ length: Math.max(0, room.maxMembers - sortedMembers.length) }).map((_, i) => (
          <div
            key={`slot-${i}`}
            className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 p-3.5 flex items-center gap-3 text-neutral-400"
          >
            <div className="w-10 h-10 rounded-full border border-dashed border-neutral-300 dark:border-neutral-700 flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
            <span className="text-xs">Waiting for player...</span>
          </div>
        ))}
      </div>

      {/* Chat / Mic Tabs */}
      <div className="rounded-2xl bg-white dark:bg-[#111115] border border-neutral-200 dark:border-neutral-800 overflow-hidden">
        <div className="grid grid-cols-2 border-b border-neutral-200 dark:border-neutral-800">
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={`h-11 text-xs font-bold tracking-wide uppercase transition-colors ${
              activeTab === 'chat'
                ? 'text-[#9B731E] dark:text-[#E7C97A] border-b-2 border-[#C9A24B] bg-[#C9A24B]/[0.06]'
                : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
            }`}
          >
            Text Chat
          </button>
          <button
            type="button"
            onClick={handleOpenVoiceTab}
            className={`h-11 text-xs font-bold tracking-wide uppercase transition-colors flex items-center justify-center gap-1.5 ${
              activeTab === 'voice'
                ? 'text-[#9B731E] dark:text-[#E7C97A] border-b-2 border-[#C9A24B] bg-[#C9A24B]/[0.06]'
                : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
            }`}
          >
            <Mic className={`w-3.5 h-3.5 ${micConnected ? 'text-emerald-500' : ''}`} />
            Mic / Voice Chat
          </button>
        </div>

        {activeTab === 'chat' ? (
          <div className="flex flex-col h-[390px]">
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {messages.length === 0 ? (
                <p className="text-xs text-center text-neutral-500 py-10">
                  Abhi koi message nahi hai. Pehla message, emoji ya Starkar GIF bhejein!
                </p>
              ) : (
                messages.map((msg) => {
                  if (msg.isSystem || msg.messageType === 'system') {
                    return (
                      <div key={msg.id} className="flex justify-center my-1">
                        <span className="px-3 py-1 rounded-full bg-[#C9A24B]/12 border border-[#C9A24B]/30 text-[11px] font-medium text-[#9B731E] dark:text-[#E7C97A] text-center">
                          {msg.text}
                        </span>
                      </div>
                    );
                  }

                  const mine = msg.senderId === profile?.uid;
                  const resolvedUsername =
                    msg.senderUsername || memberById[msg.senderId]?.username || msg.senderName;
                  const colorClass = memberColorMap[msg.senderId] || (mine ? 'text-sky-500' : 'text-emerald-500');

                  return (
                    <div key={msg.id} className={`flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'}`}>
                      {!mine && (
                        <Avatar src={msg.senderAvatarUrl} name={msg.senderName} size="xs" />
                      )}
                      <div className={`flex flex-col max-w-[78%] ${mine ? 'items-end' : 'items-start'}`}>
                        {/* Distinct colored @username at ~40% opacity above every message */}
                        <span className={`text-[10px] font-semibold mb-0.5 px-1 opacity-40 ${colorClass}`}>
                          @{resolvedUsername}
                        </span>

                        {msg.messageType === 'gif' && msg.gifId ? (
                          <StarkarGifCard gifId={msg.gifId} />
                        ) : msg.messageType === 'sticker' && msg.stickerId ? (
                          <StarkarStickerBadge stickerId={msg.stickerId} size="lg" />
                        ) : (
                          <div
                            className={`rounded-2xl px-3.5 py-2 text-sm ${
                              mine
                                ? 'gold-gradient-bg text-[#09090B] font-medium'
                                : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100'
                            }`}
                          >
                            <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={chatEndRef} />
            </div>

            {showEmoji && (
              <div className="border-t border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#0D0D11]">
                {/* Emoji / GIF Tabs */}
                <div className="flex items-center justify-between px-3 pt-2 pb-1.5 border-b border-neutral-200/70 dark:border-neutral-800/80 gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPickerTab('emoji')}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                        pickerTab === 'emoji'
                          ? 'gold-gradient-bg text-[#09090B]'
                          : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
                      }`}
                    >
                      Emoji (100+)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickerTab('gif')}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors ${
                        pickerTab === 'gif'
                          ? 'gold-gradient-bg text-[#09090B]'
                          : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
                      }`}
                    >
                      <Sparkles className="w-3 h-3" />
                      GIF
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowEmoji(false)}
                    className="p-1 rounded-md text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                    aria-label="Close picker"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {pickerTab === 'emoji' ? (
                  <div className="p-2.5 space-y-2">
                    <div className="flex items-center gap-1 overflow-x-auto pb-1">
                      {EMOJI_CATEGORIES.map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setEmojiCategory(cat.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors ${
                            emojiCategory === cat.id
                              ? 'bg-[#C9A24B]/20 text-[#9B731E] dark:text-[#E7C97A] border border-[#C9A24B]/40'
                              : 'text-neutral-500 hover:bg-neutral-200/70 dark:hover:bg-neutral-800'
                          }`}
                        >
                          {cat.icon} {cat.label}
                        </button>
                      ))}
                    </div>

                    {emojiCategory === 'starkar' ? (
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 max-h-36 overflow-y-auto py-1">
                        {STARKAR_STICKERS.map((sticker) => (
                          <button
                            key={sticker.id}
                            type="button"
                            onClick={() => void handleSendSticker(sticker.id, sticker.label)}
                            className="flex flex-col items-center gap-1 p-1.5 rounded-xl hover:bg-neutral-200/60 dark:hover:bg-neutral-800 transition-colors"
                          >
                            <StarkarStickerBadge stickerId={sticker.id} size="sm" />
                            <span className="text-[10px] font-medium text-neutral-500">
                              {sticker.label}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="grid grid-cols-8 sm:grid-cols-12 gap-1 max-h-36 overflow-y-auto">
                        {EMOJI_BY_CATEGORY[emojiCategory].map((em, idx) => (
                          <button
                            key={`${emojiCategory}-${idx}`}
                            type="button"
                            onClick={() => setChatText((prev) => `${prev}${em}`)}
                            className="w-8 h-8 rounded-lg hover:bg-neutral-200 dark:hover:bg-neutral-800 text-lg flex items-center justify-center"
                          >
                            {em}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2 max-h-44 overflow-y-auto">
                    {STARKAR_GIFS.map((gif) => (
                      <button
                        key={gif.id}
                        type="button"
                        onClick={() => void handleSendGif(gif.id, gif.title)}
                        className="hover:scale-[1.03] active:scale-[0.98] transition-transform"
                      >
                        <StarkarGifCard gifId={gif.id} compact />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <form
              onSubmit={(e) => void handleSendMessage(e)}
              className="p-3 border-t border-neutral-200 dark:border-neutral-800 flex items-center gap-2"
            >
              <button
                type="button"
                onClick={() => {
                  setPickerTab('emoji');
                  setShowEmoji((v) => !v);
                }}
                aria-label="Toggle emoji picker"
                className={`w-10 h-10 rounded-xl border flex items-center justify-center transition-colors ${
                  showEmoji && pickerTab === 'emoji'
                    ? 'border-[#C9A24B] bg-[#C9A24B]/15 text-[#9B731E] dark:text-[#E7C97A]'
                    : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:border-[#C9A24B]'
                }`}
              >
                <Smile className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setPickerTab('gif');
                  setShowEmoji((v) => (pickerTab === 'gif' ? !v : true));
                }}
                aria-label="Toggle GIF picker"
                className={`h-10 px-2.5 rounded-xl border text-[11px] font-black tracking-wide transition-colors ${
                  showEmoji && pickerTab === 'gif'
                    ? 'border-[#C9A24B] bg-[#C9A24B]/15 text-[#9B731E] dark:text-[#E7C97A]'
                    : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:border-[#C9A24B]'
                }`}
              >
                GIF
              </button>
              <input
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
                maxLength={1000}
                placeholder="Type a message..."
                className="flex-1 h-10 px-3.5 rounded-xl bg-neutral-50 dark:bg-[#18181D] border border-neutral-200 dark:border-neutral-800 text-sm focus:outline-none focus:border-[#C9A24B]"
              />
              <button
                type="submit"
                disabled={sendingMsg || !chatText.trim()}
                className="h-10 px-4 rounded-xl gold-gradient-bg text-[#09090B] text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send className="w-4 h-4" />
                Send
              </button>
            </form>
          </div>
        ) : (
          <div className="p-6 flex flex-col items-center justify-center text-center gap-4 min-h-[280px]">
            {/* Big status mic icon */}
            <div className="relative">
              <div
                className={`w-20 h-20 rounded-full flex items-center justify-center border-2 transition-all ${
                  micPermission === 'denied'
                    ? 'border-red-500 bg-red-500/15 text-red-500'
                    : micConnected && micOn
                      ? 'border-emerald-500 bg-emerald-500/15 text-emerald-500'
                      : micConnected && !micOn
                        ? 'border-amber-500 bg-amber-500/15 text-amber-500'
                        : 'border-neutral-300 dark:border-neutral-700 bg-neutral-100 dark:bg-neutral-800 text-neutral-500'
                }`}
              >
                {micPermission === 'denied' ? (
                  <MicOff className="w-9 h-9" />
                ) : micConnected && micOn ? (
                  <Mic className={`w-9 h-9 ${speakingMap[profile?.uid || ''] ? 'animate-bounce' : ''}`} />
                ) : (
                  <MicOff className="w-9 h-9" />
                )}
              </div>
              {micConnected && micOn && speakingMap[profile?.uid || ''] && (
                <span className="absolute -inset-1.5 rounded-full border-2 border-emerald-500 animate-ping pointer-events-none" />
              )}
            </div>

            {/* Clear Status Labels */}
            <div className="space-y-1">
              {micPermission === 'denied' ? (
                <button
                  type="button"
                  onClick={() => void requestAndConnectMic(true)}
                  className="text-xs font-bold text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-2.5 hover:bg-red-500/20 transition-colors"
                >
                  Mic Permission Band Hai, Yahan Click Karke ON Karo
                </button>
              ) : (
                <>
                  <p className={`text-sm font-semibold ${micConnected ? 'text-emerald-500' : ''}`}>
                    {micConnected ? 'Mic Connected' : 'Connecting Mic…'}
                  </p>
                  <p className="text-xs text-neutral-500">
                    {activeAudioConnections} active audio connection(s)
                    {reconnecting && members.length >= 2 && connectedPeerIds.length < members.length - 1
                      ? ' · Reconnecting…'
                      : ''}
                  </p>
                </>
              )}
            </div>

            {autoplayBlocked && !speakerMuted && (
              <button
                type="button"
                onClick={() => {
                  setAutoplayBlocked(false);
                  if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
                    void audioContextRef.current.resume().catch(() => {});
                  }
                  const audios = document.querySelectorAll('audio');
                  audios.forEach((a) => {
                    a.muted = false;
                    void a.play().catch(() => {});
                  });
                }}
                className="text-xs font-semibold text-[#9B731E] dark:text-[#E7C97A] bg-[#C9A24B]/15 border border-[#C9A24B]/40 rounded-xl px-4 py-2"
              >
                Dusre ki awaaz sunne ke liye yahan tap karein
              </button>
            )}

            {voiceError && (
              <div className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-3.5 py-2.5 max-w-sm leading-relaxed">
                {voiceError}
              </div>
            )}

            {/* Two Strictly Separate Controls: Mic ON/OFF and Speaker Mute/Unmute */}
            <div className="flex flex-wrap items-center justify-center gap-3">
              {/* Button 1: Mic ON / OFF */}
              <button
                type="button"
                onClick={() => void handleToggleMic()}
                className={`h-11 px-5 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors ${
                  micPermission === 'denied'
                    ? 'border border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400'
                    : micConnected && micOn
                      ? 'bg-emerald-500 text-white hover:bg-emerald-600'
                      : 'border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                {micConnected && micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                {micConnected ? (micOn ? 'Mic On' : 'Mic Off') : 'Turn Mic On'}
              </button>

              {/* Button 2: Speaker Mute / Unmute */}
              <button
                type="button"
                onClick={() => void handleToggleSpeaker()}
                className={`h-11 px-5 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors border ${
                  speakerMuted
                    ? 'border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {speakerMuted ? (
                  <>
                    <VolumeX className="w-4 h-4" />
                    Speaker Muted
                  </>
                ) : (
                  <>
                    <Volume2 className="w-4 h-4" />
                    Speaker On
                  </>
                )}
              </button>

              {/* Manual Reconnect helper when 2+ members are in room */}
              {members.length >= 2 && (
                <button
                  type="button"
                  onClick={() => void handleForceReconnect()}
                  className="h-11 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 text-xs font-semibold flex items-center gap-1.5 hover:border-[#C9A24B]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${reconnecting ? 'animate-spin' : ''}`} />
                  Reconnect
                </button>
              )}
            </div>

            <p className="text-[11px] text-neutral-400 max-w-sm">
              Mic Off karne se aapki awaaz nahi jayegi par connection bana rahega. Speaker Mute karne se dusre ki awaaz band hogi.
            </p>
          </div>
        )}
      </div>

      {/* Invite Online Followers Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#121216] border border-neutral-200 dark:border-neutral-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Invite Online Followers</h2>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {loadingFollowers ? (
              <p className="text-xs text-center text-neutral-500 py-8">Loading online followers...</p>
            ) : onlineFollowers.length === 0 ? (
              <p className="text-xs text-center text-neutral-500 py-8">
                Abhi aapke koi followers online nahi hain.
              </p>
            ) : (
              <div className="max-h-72 overflow-y-auto space-y-2.5">
                {onlineFollowers.map((f) => {
                  const invited = invitedUids.has(f.uid);
                  return (
                    <div
                      key={f.uid}
                      className="flex items-center justify-between gap-3 p-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar src={f.avatarUrl} name={f.displayName} size="sm" />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold truncate">{f.displayName}</p>
                          <p className="text-[11px] text-emerald-500">Online · @{f.username}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={invited}
                        onClick={() => void handleInviteFollower(f)}
                        className={`h-8 px-3 rounded-lg text-xs font-semibold shrink-0 ${
                          invited
                            ? 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500'
                            : 'gold-gradient-bg text-[#09090B]'
                        }`}
                      >
                        {invited ? 'Invited' : 'Send Invite'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
