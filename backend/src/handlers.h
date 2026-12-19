#pragma once
#include <string>
#include <nlohmann/json.hpp>

namespace vt::handlers {

// Both handlers receive an Eventarc Firestore event, already decoded from
// protobuf (see firestore_event.h) into REST-style JSON:
// {"value": {"name": ..., "fields": {...}}, ...}.
// They log errors instead of throwing, so Eventarc does not retry for hours.

// calls/{callId} created → push "Incoming Call" to the callee (1:1) or
// "call started" to the other members (group) via FCM.
void onCallCreated(const nlohmann::json& event);

// chats/{chatId}/messages/{messageId} created → if it is a WebM/Ogg voice
// message, transcode to MP3 (so iOS Safari can play it) and update the message.
void onMessageCreated(const nlohmann::json& event);

// POST /api/ice-servers — STUN/TURN servers for WebRTC calls. `uid` is already
// verified from the Firebase ID token; banned users get 403. TURN credentials
// are short-lived HMAC credentials for voidtalk-turn (see backend/turn/).
int issueIceServers(const std::string& uid, nlohmann::json& out);

} // namespace vt::handlers
