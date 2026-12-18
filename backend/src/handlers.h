#pragma once
#include <string>
#include <nlohmann/json.hpp>

namespace vt::handlers {

// Both handlers receive an Eventarc Firestore event, already decoded from
// protobuf (see firestore_event.h) into REST-style JSON:
// {"value": {"name": ..., "fields": {...}}, ...}.
// They log errors instead of throwing, so Eventarc does not retry for hours.

// calls/{callId} created → push "Incoming Call" to the callee via FCM.
void onCallCreated(const nlohmann::json& event);

// chats/{chatId}/messages/{messageId} created → if it is a WebM/Ogg voice
// message, transcode to MP3 (so iOS Safari can play it) and update the message.
void onMessageCreated(const nlohmann::json& event);

// POST /api/zego-token — issue a ZEGOCLOUD call token to `uid` (already
// verified from the Firebase ID token) for `roomId`, but only if the user is a
// participant of that chat (group call) or a party of an active call in that
// room. Returns the HTTP status and fills `out` with the JSON response.
int issueZegoToken(const std::string& uid, const std::string& roomId, nlohmann::json& out);

} // namespace vt::handlers
