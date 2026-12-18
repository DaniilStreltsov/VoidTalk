#pragma once
#include <cstdint>
#include <string>

namespace vt::zego {

// Generates a ZEGOCLOUD "Token04" (the format of Zego's official
// zego_server_assistant), signed with the project's ServerSecret.
//   payload: optional privilege JSON (room restriction); "" for basic auth.
// Throws std::runtime_error on bad secret / crypto failure.
std::string generateToken04(uint32_t appId, const std::string& userId, const std::string& serverSecret,
                            int64_t effectiveSeconds, const std::string& payload);

// Privilege payload that limits the token to one room (login + publish).
// Enforced by Zego when "room-level authentication" is enabled for the project.
std::string roomPrivilegePayload(const std::string& roomId);

} // namespace vt::zego
