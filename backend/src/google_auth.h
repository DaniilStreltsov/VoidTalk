#pragma once
#include <string>

namespace vt {

// OAuth2 access token of the Cloud Run service account (cached, refreshed
// automatically). Locally, set GOOGLE_OAUTH_ACCESS_TOKEN instead
// (e.g. from `gcloud auth print-access-token`).
// Throws std::runtime_error if no token can be obtained.
std::string accessToken();

// "Authorization: Bearer <token>" header line.
std::string authHeader();

// GCP / Firebase project id (env GOOGLE_CLOUD_PROJECT, else metadata server).
std::string projectId();

} // namespace vt
