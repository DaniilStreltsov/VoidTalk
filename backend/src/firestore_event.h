#pragma once
#include <string>
#include <nlohmann/json.hpp>

namespace vt::firestore_event {

// Eventarc delivers Firestore events as protobuf
// (google.events.cloud.firestore.v1.DocumentEventData, Content-Type
// application/protobuf — JSON is not offered for this event type).
//
// This decodes that message into the same JSON shape the Firestore REST API
// uses, so the handlers can treat both alike:
//   {"value":    {"name": "...", "fields": {"x": {"stringValue": "..."}}, ...},
//    "oldValue": {...}}
// Throws std::runtime_error on malformed input.
nlohmann::json decodeDocumentEventData(const std::string& bytes);

} // namespace vt::firestore_event
