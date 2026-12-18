#pragma once
#include <optional>
#include <string>

namespace vt::firebase_auth {

// Verifies a Firebase Authentication ID token (the JWT the web app gets from
// `auth.currentUser.getIdToken()`):
//   • RS256 signature against Google's published certificates (cached)
//   • iss / aud match this project, exp / iat / auth_time are valid, sub set
// Returns the user's uid, or std::nullopt (with `error` set) if invalid.
std::optional<std::string> verifyIdToken(const std::string& idToken, std::string& error);

// Extracts the token from an "Authorization: Bearer <token>" header value.
std::string bearerToken(const std::string& authorizationHeader);

} // namespace vt::firebase_auth
