import React, { useEffect, useRef } from 'react';
import { useCall } from '../contexts/CallContext';
import { Phone, PhoneOff } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { CallerAvatar } from "@/components/ui/caller-avatar";
import { CallActionButton } from "@/components/ui/call-action-button";
import { useAuth } from '../contexts/AuthContext';
import { ZegoUIKitPrebuilt } from '@zegocloud/zego-uikit-prebuilt';
import toast from 'react-hot-toast';
import { getZegoToken } from '../lib/zegoToken';

export function CallScreen() {
    const {
        callStatus, callData, endCall, answerCall, zegoRoomId, isMinimized, setIsMinimized, groupCallMembers
    } = useCall() as any;
    const { currentUser } = useAuth() as any;

    const zegoContainerRef = useRef<HTMLDivElement>(null);
    const joinedRef = useRef<boolean>(false);
    // Read the latest values without re-running the join effect: callData and
    // currentUser change during a call (Firestore updates), and re-running the
    // effect would tear down and rejoin the Zego room mid-call.
    const callDataRef = useRef(callData);
    const currentUserRef = useRef(currentUser);
    const endCallRef = useRef(endCall);
    callDataRef.current = callData;
    currentUserRef.current = currentUser;
    endCallRef.current = endCall;

    // Fetch the call token while the call is still ringing, so joining is instant.
    useEffect(() => {
        if (zegoRoomId && callStatus !== 'idle') {
            getZegoToken(zegoRoomId).catch(() => { /* retried on join */ });
        }
    }, [zegoRoomId, callStatus]);

    useEffect(() => {
        if (callStatus === 'connected' && zegoContainerRef.current && !joinedRef.current) {
            joinedRef.current = true;
            let zpInstance: any = null;
            let isDestroying = false;

            const joinZegoRoom = async (element: HTMLDivElement) => {
                // SECURITY: the token is signed by the backend, which checks that
                // this user belongs to the call. The Zego ServerSecret is no
                // longer shipped to the browser.
                let zegoAuth;
                try {
                    zegoAuth = await getZegoToken(zegoRoomId);
                } catch (err) {
                    console.error('[CallScreen] Could not get call token:', err);
                    toast.error("Could not connect the call. Please try again.");
                    return;
                }
                if (isDestroying) return; // call ended while we were waiting

                const kitToken = ZegoUIKitPrebuilt.generateKitTokenForProduction(
                    zegoAuth.appId,
                    zegoAuth.token,
                    zegoRoomId,
                    zegoAuth.userId,
                    currentUserRef.current?.displayName || currentUserRef.current?.phoneNumber || 'User'
                );

                // Create instance object from kit token.
                const zp = ZegoUIKitPrebuilt.create(kitToken);
                zpInstance = zp;

                // Pre-check hardware to prevent Zego crash on missing webcam/mic/speaker
                // AVOID INJECTING ASYNC PROMISES (`enumerateDevices()`) HERE ON IOS SAFARI! 
                // Awaiting anything forces Safari to discard the original user gesture from the "Answer Call" button.
                // When Zego subsequently attempts `getUserMedia()`, Safari will silently deny it and crash the layout to gray.
                let hasVideo = true;
                let hasAudio = true;

                const isMobileBrowser = /Mobile|Android|iP(hone|od|ad)/i.test(navigator.userAgent);

                const menuButtons = [
                    'toggleMicrophoneButton',
                    'toggleCameraButton',
                    'switchAudioOutputButton'
                ];

                if (!isMobileBrowser) {
                    menuButtons.push('toggleScreenSharingButton');
                }

                if (hasVideo) menuButtons.push('switchCameraButton');

                // start the call
                zp.joinRoom({
                    container: element,
                    sharedLinks: [],
                    scenario: {
                        mode: callDataRef.current?.isGroup ? ZegoUIKitPrebuilt.GroupCall : ZegoUIKitPrebuilt.OneONoneCall,
                    },
                    showPreJoinView: false,
                    showLeaveRoomConfirmDialog: false,
                    showRoomTimer: false,
                    showTextChat: false,
                    showUserList: false,
                    showRoomDetailsButton: false,
                    layout: "Sidebar", // Permits focal pinning directly native to the Web SDK
                    bottomMenuBarConfig: {
                        buttons: menuButtons,
                    },
                    useSpeakerWhenJoining: callDataRef.current?.callType === 'video',
                    showLeavingView: false,
                    turnOnMicrophoneWhenJoining: hasAudio,
                    turnOnCameraWhenJoining: callDataRef.current?.callType === 'video' && hasVideo,
                    showMyCameraToggleButton: true,
                    showMyMicrophoneToggleButton: true,
                    onLeaveRoom: () => {
                        // Only tear down the Firebase call structure natively if 
                        // the user specifically clicked the Zego "End Call" button, 
                        // NOT if the component is just unmounting during a page refresh!
                        if (!isDestroying) {
                            setTimeout(() => {
                                endCallRef.current();
                            }, 1500); // 1.5s delay defers React's unmount execution, enabling Zego's asynchronous native `this.tracer` DOM timeouts to fire flawlessly!
                        }
                    }
                });
            };

            joinZegoRoom(zegoContainerRef.current);

            return () => {
                isDestroying = true;
                if (zpInstance) {
                    // Extracting the third-party destruction script out of VoidTalk's synchronous 
                    // React commit phase. If Zego's internal telemetry objects (`this.tracer`) are null, 
                    // natively unmounting crashes the entire page. This defers it into the event loop safely.
                    setTimeout(() => {
                        try {
                            zpInstance.destroy();
                        } catch (e) {
                            console.warn("Handled Zego destruction leak:", e);
                        }
                    }, 0);
                }
                joinedRef.current = false;
            };
        }
    }, [callStatus, zegoRoomId]);

    // Timer logic
    const [callDuration, setCallDuration] = React.useState(0);

    useEffect(() => {
        let interval: NodeJS.Timeout;
        if (callStatus === 'connected') {
            interval = setInterval(() => {
                setCallDuration(prev => prev + 1);
            }, 1000);
        } else {
            setCallDuration(0);
        }
        return () => clearInterval(interval);
    }, [callStatus]);

    // Keep mobile device awake natively during active calls
    useEffect(() => {
        let wakeLock: any = null;

        const requestWakeLock = async () => {
            try {
                if ('wakeLock' in navigator) {
                    wakeLock = await (navigator as any).wakeLock.request('screen');
                }
            } catch (err) {
                console.warn("Wake lock failed or prevented by battery policy", err);
            }
        };

        const handleVisibilityChange = () => {
            if (wakeLock !== null && document.visibilityState === 'visible') {
                requestWakeLock();
            }
        };

        if (callStatus === 'connected') {
            requestWakeLock();
            document.addEventListener('visibilitychange', handleVisibilityChange);
        }

        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            if (wakeLock) {
                wakeLock.release().catch(() => { });
                wakeLock = null;
            }
        };
    }, [callStatus]);

    if (callStatus === 'idle' || !callData) return null;

    const isIncoming = callStatus === 'ringing' && callData.type === 'incoming';
    const isOutgoing = callStatus === 'ringing' && callData.type === 'outgoing';

    const callerName = callData.callerName || 'Unknown';
    const callerAvatar = callData.callerPhotoURL;

    const formatDuration = (seconds: number) => {
        const m = Math.floor(seconds / 60).toString().padStart(2, '0');
        const s = (seconds % 60).toString().padStart(2, '0');
        return `${m}:${s}`;
    };

    // If minimized, CallScreen ONLY provides the invisible Zego container while Messenger handles the actual blue banner UI.
    return (
        <div
            className={
                isMinimized
                    ? "fixed bottom-0 right-0 w-[1px] h-[1px] opacity-0 pointer-events-none z-[-1]"
                    : "fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/95 text-white backdrop-blur-md animate-in fade-in zoom-in duration-300 overflow-hidden"
            }
        >
            {/* The Invisible Container for Minimized Zego audio flowing */}
            <div
                ref={zegoContainerRef}
                className={
                    callStatus === 'connected'
                        ? (isMinimized ? "absolute w-full h-full" : "absolute inset-0 w-full h-full z-50 bg-zinc-900")
                        : "hidden"
                }
            />

            {/* Modern VoidTalk Ringing UI Layer (Only visible when full-screen and ringing) */}
            {!isMinimized && callStatus === 'ringing' && (
                <div className="absolute inset-0 flex h-full flex-col items-center justify-between bg-background overflow-hidden animate-in fade-in duration-300">
                    {/* Subtle ambient glow */}
                    <div className="pointer-events-none absolute inset-0">
                        <div className="absolute left-1/2 top-1/4 h-80 w-80 -translate-x-1/2 -translate-y-1/2 rounded-full bg-call-accept/10 blur-[120px]" />
                    </div>

                    {/* Minimize toggle at top left - keep our functionality while using new style */}
                    <button
                        onClick={() => setIsMinimized(true)}
                        className="absolute top-6 left-6 z-[60] bg-white/10 hover:bg-white/20 text-white px-4 py-2 rounded-full transition-all flex items-center gap-2"
                    >
                        <span className="text-sm font-bold tracking-wide">⤢ Minimize</span>
                    </button>

                    {/* Top section: Label */}
                    <div className="relative z-10 flex flex-col items-center gap-2 pt-14 animate-[slide-up-fade_0.5s_ease-out]">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-call-accept/10 px-3 py-1 text-xs font-medium tracking-wide text-call-accept">
                            <span className="relative flex h-2 w-2">
                                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-call-accept opacity-75"></span>
                                <span className="relative inline-flex h-2 w-2 rounded-full bg-call-accept"></span>
                            </span>
                            {isIncoming ? 'Incoming Call' : 'Calling...'}
                        </span>
                    </div>

                    {/* Center: Avatar and name */}
                    <div className="relative z-[50] flex flex-col items-center gap-6 animate-[slide-up-fade_0.7s_ease-out] mt-16 md:mt-0">
                        {callData.isGroup ? (
                            <div className="flex items-center justify-center -space-x-6">
                                {(groupCallMembers.length > 0 ? groupCallMembers : [{ uid: 'caller', photoURL: callerAvatar, name: callerName }]).slice(0, 3).map((m: any, i: number) => (
                                    <div key={m.uid} style={{ zIndex: 50 - i }} className="relative rounded-full border-4 border-background bg-background shadow-2xl">
                                        <CallerAvatar src={m.photoURL} alt={m.name || 'User'} size="md" pulse={i === 0 && isIncoming} />
                                    </div>
                                ))}
                                {groupCallMembers.length > 3 && (
                                    <div style={{ zIndex: 40 }} className="relative flex h-24 w-24 items-center justify-center rounded-full border-4 border-background bg-zinc-800 text-2xl font-bold text-white shadow-2xl ring-2 ring-call-accept/20 ring-offset-2 ring-offset-background">
                                        +{groupCallMembers.length - 3}
                                    </div>
                                )}
                            </div>
                        ) : (
                            <CallerAvatar src={callerAvatar} alt={callerName} size="lg" pulse />
                        )}

                        <div className="flex flex-col items-center gap-1">
                            <h2 className="text-3xl font-semibold text-foreground text-balance text-center">
                                {callerName}
                            </h2>
                            <p className="text-muted-foreground text-lg">
                                {callData.callType === 'video' ? 'Video call' : 'Audio call'}
                            </p>
                        </div>
                    </div>

                    {/* Bottom: Accept / Decline buttons only */}
                    <div className="relative z-[60] flex items-center justify-center gap-16 pb-14 mt-auto md:mb-16 animate-[slide-up-fade_0.9s_ease-out]">
                        {isIncoming && (
                            <CallActionButton
                                icon={<PhoneOff className="h-7 w-7" />}
                                label="Decline"
                                variant="decline"
                                size="lg"
                                onClick={endCall}
                            />
                        )}
                        {!isIncoming && (
                            <CallActionButton
                                icon={<PhoneOff className="h-7 w-7" />}
                                label="Cancel"
                                variant="decline"
                                size="lg"
                                onClick={endCall}
                            />
                        )}
                        {isIncoming && (
                            <CallActionButton
                                icon={<Phone className="h-7 w-7" />}
                                label="Accept"
                                variant="accept"
                                size="lg"
                                onClick={answerCall}
                            />
                        )}
                    </div>
                </div>
            )}

            {/* Zego Minimize Toggle (Full Screen mode only) */}
            {!isMinimized && callStatus === 'connected' && (
                <div className="absolute top-6 left-6 z-[999] flex gap-4">
                    <button
                        onClick={() => setIsMinimized(true)}
                        className="bg-black/40 hover:bg-black/60 backdrop-blur-md text-white px-5 py-2.5 rounded-full transition-all shadow-xl border border-white/20 select-none cursor-pointer flex items-center gap-2"
                    >
                        <span className="text-sm font-semibold tracking-wide flex items-center gap-2 pointer-events-none">⤢ Minimize to Chat</span>
                    </button>

                    <button
                        onClick={endCall}
                        className="bg-red-500 hover:bg-red-600 backdrop-blur-md text-white px-6 py-2.5 rounded-full transition-all shadow-[0_0_20px_rgba(239,68,68,0.4)] border border-red-400 select-none cursor-pointer flex items-center gap-2"
                    >
                        <PhoneOff className="w-4 h-4 pointer-events-none" fill="currentColor" />
                        <span className="text-sm font-semibold tracking-wide pointer-events-none">End Call</span>
                    </button>
                </div>
            )}

            {/* Zego Add Participant Trigger (Full Screen Group mode only) */}
            {!isMinimized && callStatus === 'connected' && callData?.isGroup && (
                <div className="absolute top-6 right-6 z-[999] flex gap-4">
                    <button
                        onClick={() => {
                            setIsMinimized(true);
                            toast("Minimized! You can add members from Group Settings.", { icon: '👥' });
                        }}
                        className="bg-primary/90 hover:bg-primary border border-primary-foreground/20 backdrop-blur-md text-primary-foreground px-5 py-2.5 rounded-full transition-all shadow-xl select-none cursor-pointer flex items-center gap-2"
                    >
                        <span className="text-sm font-semibold tracking-wide flex items-center gap-2 pointer-events-none">+ Add Participant</span>
                    </button>
                </div>
            )}
        </div >
    );
}
