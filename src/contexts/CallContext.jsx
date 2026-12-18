// @ts-nocheck
import React, { createContext, useContext, useState, useRef, useEffect } from 'react';
import { db } from '../firebase';
import { doc, onSnapshot, updateDoc, collection, addDoc, setDoc, getDoc, query, where } from 'firebase/firestore';
import { useAuth } from './AuthContext';
import toast from 'react-hot-toast';

// Audio routed purely through local Vite public assets directly averting browser Content-Security ORB constraints and tracking flags flawlessly!
const incomingAudio = new Audio('/ringtone.mp3');
incomingAudio.loop = true;

const outgoingAudio = new Audio('/ringtone.mp3');
outgoingAudio.loop = true;

const CallContext = createContext({});

export function useCall() {
    return useContext(CallContext);
}

export function CallProvider({ children }) {
    const { currentUser } = useAuth();

    // ZegoCloud Call State
    const [callData, setCallData] = useState(null);
    const [callStatus, setCallStatus] = useState('idle');
    const [isMinimized, setIsMinimized] = useState(false);
    const [groupCallMembers, setGroupCallMembers] = useState([]);
    
    // Zego Room Context
    const [zegoRoomId, setZegoRoomId] = useState(null);

    // References
    const callDocIdRef = useRef(null);
    const zegoRoomIdRef = useRef(null);
    const lastCallTimeRef = useRef(0);

    // Call Duration Tracker
    const [callDuration, setCallDuration] = useState(0);

    useEffect(() => {
        let interval;
        if (callStatus === 'connected') {
            interval = setInterval(() => {
                setCallDuration(prev => prev + 1);
            }, 1000);
        } else {
            setCallDuration(0);
        }
        return () => clearInterval(interval);
    }, [callStatus]);

    // Audio State Synchronization
    useEffect(() => {
        // Firebell silenced: Modern mobile browsers strictly reject asynchronous automated audio playback without explicit DOM gesture anchors.
        if (callStatus === 'ringing') {
            if (callData?.type === 'incoming') {
                incomingAudio.play().catch(e => console.warn("Ringtone playback blocked:", e));
            } else if (callData?.type === 'outgoing') {
                outgoingAudio.play().catch(e => console.warn("Dialing playback blocked:", e));
            }
        } else {
            incomingAudio.pause();
            incomingAudio.currentTime = 0;
            outgoingAudio.pause();
            outgoingAudio.currentTime = 0;
        }
    }, [callStatus, callData]);

    // Incoming Call Listener
    useEffect(() => {
        if (!currentUser) return;

        // Permission is asked on the user's first click (see lib/notifications);
        // browsers ignore prompts that are not triggered by a user action.

        let unsubscribe = () => { };

        try {
            // SECURITY: only subscribe to calls this user takes part in.
            // (Listening to the whole `calls` collection leaked every user's
            // call history to everyone, and is now rejected by firestore.rules.)
            const callsRef = collection(db, 'calls');
            const docsBySource = { caller: new Map(), callee: new Map() };

            const handleSnapshot = (source) => (snapshot) => {
                const current = new Map();
                snapshot.forEach(docSnap => current.set(docSnap.id, docSnap.data()));
                docsBySource[source] = current;

                if (zegoRoomIdRef.current) {
                    const activeMembers = [];
                    new Map([...docsBySource.caller, ...docsBySource.callee]).forEach(d => {
                        if (d.chatId === zegoRoomIdRef.current && (d.status === 'ringing' || d.status === 'connected')) {
                            if (!activeMembers.some(m => m.uid === d.callerId)) {
                                activeMembers.push({ uid: d.callerId, name: d.callerName, photoURL: d.callerPhotoURL, status: d.status });
                            }
                            if (d.status === 'connected' && !activeMembers.some(m => m.uid === d.calleeId)) {
                                activeMembers.push({ uid: d.calleeId, name: d.calleeName, photoURL: d.calleePhotoURL, status: d.status });
                            }
                        }
                    });
                    setGroupCallMembers(activeMembers);
                }

                snapshot.docChanges().forEach((change) => {
                    const data = change.doc.data();

                    if (change.type === 'added' || change.type === 'modified') {
                        const isCaller = data.callerId === currentUser.uid;
                        const isCallee = data.calleeId === currentUser.uid;

                        if (!isCaller && !isCallee) return;

                        // Call Restoration & Incoming Handling
                        if (callStatus === 'idle' && (data.status === 'ringing' || data.status === 'connected')) {
                            // Anti-Ghosting protection: ignore connections disconnected from DB bounds
                            if (data.createdAt) {
                                const callStart = new Date(data.createdAt).getTime();
                                if (Date.now() - callStart > 60 * 60 * 1000) return;
                            }

                            callDocIdRef.current = change.doc.id;
                            zegoRoomIdRef.current = data.zegoRoomId;
                            setZegoRoomId(data.zegoRoomId);
                            setCallData({
                                type: isCaller ? 'outgoing' : 'incoming',
                                callerName: isCaller ? (data.calleeName || 'Contact') : data.callerName,
                                callerPhotoURL: isCaller ? null : data.callerPhotoURL,
                                callType: data.callType || 'audio',
                                chatId: data.chatId || null,
                                isGroup: data.isGroup || false
                            });
                            setCallStatus(data.status);
                            
                            // If it's a restored call from a fresh page load (not a new incoming ring)
                            if (change.type === 'added') {
                                const callStart = new Date(data.createdAt || Date.now()).getTime();
                                if (Date.now() - callStart > 5000) {
                                    setIsMinimized(true);
                                }
                            }

                            // Notification logic for pure incoming
                            if (isCallee && data.status === 'ringing' && change.type === 'added') {
                                if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted' && document.visibilityState === 'hidden') {
                                    const notif = new Notification(`Incoming Call`, {
                                        body: `${data.callerName} is calling you.`,
                                        icon: data.callerPhotoURL || '/vite.svg',
                                        vibrate: [200, 100, 200, 100, 200, 100, 200],
                                        requireInteraction: true 
                                    });
                                    notif.onclick = () => { window.focus(); notif.close(); }
                                }
                            }
                            return;
                        }

                        // Normal tracking state machine updates
                        if (callDocIdRef.current === change.doc.id) {
                            if (isCaller && data.status === 'connected' && callStatus === 'ringing') {
                                setCallStatus('connected');
                            }
                            if (data.status === 'ended') {
                                handleRemoteHangup();
                            }
                        }
                    }

                    if (change.type === 'removed' && callDocIdRef.current === change.doc.id) {
                        handleRemoteHangup();
                    }
                });
            };
            const handleError = (error) => {
                console.warn("Call listener error (likely pending auth):", error);
            };

            const unsubCaller = onSnapshot(query(callsRef, where('callerId', '==', currentUser.uid)), handleSnapshot('caller'), handleError);
            const unsubCallee = onSnapshot(query(callsRef, where('calleeId', '==', currentUser.uid)), handleSnapshot('callee'), handleError);
            unsubscribe = () => { unsubCaller(); unsubCallee(); };
        } catch (err) {
            console.warn("Could not start call listener:", err);
        }

        return () => unsubscribe();
    }, [currentUser, callStatus]);

    const writeCallHistoryMessage = async (callId, callStatus, extraFields = {}) => {
        if (callData?.chatId && callId && currentUser) {
            try {
                const msgRef = doc(db, "chats", callData.chatId, "messages", `call_${callId}`)
                const callType = callData?.callType || 'audio'
                await setDoc(msgRef, {
                    text: callStatus,
                    senderId: currentUser.uid,
                    systemType: "call_ended",
                    callType,
                    callStatus,
                    callDurationSec: extraFields.callDurationSec || 0,
                    timestamp: new Date()
                });

                // Also update the chat document so the call appears as the last message
                // and increments unread counts for other participants
                const chatRef = doc(db, "chats", callData.chatId)
                const freshSnap = await getDoc(chatRef)
                const freshData = freshSnap.exists() ? freshSnap.data() : null
                if (freshData) {
                    const callLabel = callType === 'video'
                        ? (callStatus === 'missed' ? '📵 Missed video call' : callStatus === 'canceled' ? '📵 Canceled video call' : '📹 Video call')
                        : (callStatus === 'missed' ? '📵 Missed call' : callStatus === 'canceled' ? '📵 Canceled call' : '📞 Call')

                    const newUnreadCounts = { ...(freshData.unreadCounts || {}) }
                    ;(freshData.participants || []).forEach(p => {
                        if (p !== currentUser.uid) {
                            newUnreadCounts[p] = (newUnreadCounts[p] || 0) + 1
                        }
                    })

                    await updateDoc(chatRef, {
                        lastMessage: callLabel,
                        lastSenderId: currentUser.uid,
                        updatedAt: new Date(),
                        unreadCounts: newUnreadCounts
                    }).catch(e => console.error("Could not update chat doc after call", e))
                }
            } catch (e) {
                console.error("Could not write call history message", e);
            }
        }
    };

    const cleanupCall = () => {
        incomingAudio.pause();
        incomingAudio.currentTime = 0;
        outgoingAudio.pause();
        outgoingAudio.currentTime = 0;
        
        setCallData(null);
        setCallStatus('idle');
        setZegoRoomId(null);
        setCallDuration(0);
        setIsMinimized(false);
        setGroupCallMembers([]);
        callDocIdRef.current = null;
        zegoRoomIdRef.current = null;
    };

    const handleRemoteHangup = async () => {
        if (callData && callData.type === 'outgoing') {
            // Callee hung up:
            // - if we were still ringing → they never answered = canceled by callee
            // - if we were connected → normal call end
            const status = callStatus === 'ringing' ? 'canceled' : 'completed'
            await writeCallHistoryMessage(callDocIdRef.current, status, { callDurationSec: callDuration })
        }
        cleanupCall();
    };

    const startCall = async (calleeId, calleeName, calleePhotoURL, callType = 'audio', chatId = null) => {
        if (Date.now() - lastCallTimeRef.current < 3000) {
            toast.error("Please wait a moment before calling again.");
            return;
        }
        lastCallTimeRef.current = Date.now();

        try {
            // Generate Zego Room ID (unique document ID)
            const callDoc = doc(collection(db, 'calls'));
            const generatedZegoRoomId = chatId || callDoc.id; // Group chat uses chat ID, direct uses call ID

            callDocIdRef.current = callDoc.id;
            zegoRoomIdRef.current = generatedZegoRoomId;
            setZegoRoomId(generatedZegoRoomId);

            // Set UI State
            setCallData({
                type: 'outgoing',
                callerName: calleeName, 
                callerPhotoURL: calleePhotoURL,
                callType: callType,
                chatId: chatId,
                isGroup: false
            });
            setCallStatus('ringing');

            // Save signal to Firestore so remote user rings
            await setDoc(callDoc, {
                type: 'call',
                callerId: currentUser.uid,
                callerName: currentUser.displayName || currentUser.username || currentUser.phone || currentUser.phoneNumber || 'User',
                callerPhotoURL: currentUser.photoURL || null,
                calleeId: calleeId,
                callType: callType,
                chatId: chatId,
                zegoRoomId: generatedZegoRoomId,
                status: 'ringing',
                createdAt: new Date().toISOString()
            });

        } catch (error) {
            console.error("Error starting call:", error);
            toast.error("Could not start call.");
            cleanupCall();
        }
    };

    const startGroupCall = async (members, groupName, chatId, callType = 'audio') => {
        if (!currentUser) return;
        
        if (Date.now() - lastCallTimeRef.current < 3000) {
            toast.error("Please wait a moment before calling again.");
            return;
        }

        const otherMembers = members.filter(m => m.uid !== currentUser.uid);
        if (otherMembers.length === 0) {
            toast.error('No other members to call.');
            return;
        }
        
        lastCallTimeRef.current = Date.now();

        try {
            // Zego Group Room ID is exactly the chat ID
            const generatedZegoRoomId = chatId;
            zegoRoomIdRef.current = generatedZegoRoomId;
            setZegoRoomId(generatedZegoRoomId);

            // Host of a Group Call joins the room instantly (Discord/Teams behavior)
            setCallStatus('connected');
            setCallData({
                type: 'outgoing',
                callerName: groupName,
                callerPhotoURL: null,
                callType,
                chatId,
                isGroup: true,
                groupName,
            });

            // Signal every member individually so their UI rings
            for (const member of otherMembers) {
                const callDoc = doc(collection(db, 'calls'));
                
                // Track our main host document for cleanup
                if (!callDocIdRef.current) callDocIdRef.current = callDoc.id;

                await setDoc(callDoc, {
                    type: 'call',
                    callerId: currentUser.uid,
                    callerName: currentUser.displayName || currentUser.username || currentUser.phone || currentUser.phoneNumber || 'User',
                    callerPhotoURL: currentUser.photoURL || null,
                    calleeId: member.uid,
                    calleeName: member.name,
                    callType,
                    chatId,
                    groupCallId: callDoc.id, 
                    groupName,
                    isGroup: true,
                    zegoRoomId: generatedZegoRoomId,
                    status: 'ringing',
                    createdAt: new Date().toISOString(),
                });
            }
        } catch (error) {
            console.error('Error starting group call:', error);
            toast.error('Could not start group call.');
            cleanupCall();
        }
    };

    const answerCall = async () => {
        try {
            setCallStatus('connected');

            if (callDocIdRef.current) {
                const callDoc = doc(db, 'calls', callDocIdRef.current);
                await updateDoc(callDoc, {
                    status: 'connected'
                });
            }
        } catch (error) {
            console.error("Error answering call:", error);
            toast.error("Could not answer call.");
            cleanupCall();
        }
    };

    const endCall = async () => {
        const savedCallDocId = callDocIdRef.current
        const savedCallDuration = callDuration
        const savedCallStatus = callStatus
        if (savedCallDocId) {
            const callDoc = doc(db, 'calls', savedCallDocId);
            await updateDoc(callDoc, { status: 'ended' }).catch(() => { });

            if (callData?.chatId && callData?.type === 'outgoing' && currentUser) {
                const status = savedCallStatus === 'ringing' ? 'canceled' : 'completed'
                const callType = callData?.callType || 'audio'
                const msgRef = doc(db, "chats", callData.chatId, "messages", `call_${savedCallDocId}`)
                const callLabel = callType === 'video'
                    ? (status === 'canceled' ? '📵 Canceled video call' : '📹 Video call')
                    : (status === 'canceled' ? '📵 Canceled call' : '📞 Call')

                setDoc(msgRef, {
                    text: status,
                    senderId: currentUser.uid,
                    systemType: "call_ended",
                    callType,
                    callStatus: status,
                    callDurationSec: savedCallStatus === 'ringing' ? 0 : savedCallDuration,
                    timestamp: new Date()
                }).then(async () => {
                    // Update chat doc so call appears in sidebar list
                    try {
                        const chatRef = doc(db, "chats", callData.chatId)
                        const freshSnap = await getDoc(chatRef)
                        const freshData = freshSnap.exists() ? freshSnap.data() : null
                        if (freshData) {
                            const newUnreadCounts = { ...(freshData.unreadCounts || {}) }
                            ;(freshData.participants || []).forEach(p => {
                                if (p !== currentUser.uid) {
                                    newUnreadCounts[p] = (newUnreadCounts[p] || 0) + 1
                                }
                            })
                            await updateDoc(chatRef, {
                                lastMessage: callLabel,
                                lastSenderId: currentUser.uid,
                                updatedAt: new Date(),
                                unreadCounts: newUnreadCounts
                            })
                        }
                    } catch (e) { console.error("Could not update chat doc after call", e) }
                }).catch(e => console.error("Could not write call history message", e));
            }
        }
        cleanupCall();
    };

    const formatDuration = (seconds) => {
        const m = Math.floor(seconds / 60).toString().padStart(2, '0');
        const s = (seconds % 60).toString().padStart(2, '0');
        return `${m}:${s}`;
    };

    const value = {
        callData,
        callStatus,
        zegoRoomId,
        isMinimized,
        setIsMinimized,
        startCall,
        startGroupCall,
        answerCall,
        endCall,
        callDuration,
        formatDuration,
        groupCallMembers
    };

    return (
        <CallContext.Provider value={value}>
            {children}
        </CallContext.Provider>
    );
}
