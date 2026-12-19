cmake_minimum_required(VERSION 3.20)
project(voidtalk_backend LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

include(FetchContent)

# Header-only HTTP server
FetchContent_Declare(httplib
  URL https://github.com/yhirose/cpp-httplib/archive/refs/tags/v0.18.3.tar.gz)
# Header-only JSON
FetchContent_Declare(json
  URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz)
FetchContent_MakeAvailable(httplib json)

find_package(CURL REQUIRED)
find_package(OpenSSL REQUIRED)
find_package(Threads REQUIRED)

add_executable(voidtalk-backend
  src/main.cpp
  src/util.cpp
  src/http_client.cpp
  src/google_auth.cpp
  src/firestore.cpp
  src/fcm.cpp
  src/storage.cpp
  src/transcode.cpp
  src/handlers.cpp
  src/firebase_auth.cpp
  src/firestore_event.cpp
)

target_link_libraries(voidtalk-backend PRIVATE
  httplib::httplib
  nlohmann_json::nlohmann_json
  CURL::libcurl
  OpenSSL::SSL
  OpenSSL::Crypto
  Threads::Threads
)
target_compile_options(voidtalk-backend PRIVATE -Wall -Wextra)

# STUN/TURN relay for calls (runs on a VM, see turn/deploy-turn.sh).
# Shares logging, HTTP and Google auth helpers with the API.
add_executable(voidtalk-turn
  turn/main.cpp
  turn/stun.cpp
  turn/turn_server.cpp
  src/util.cpp
  src/http_client.cpp
  src/google_auth.cpp
)
target_include_directories(voidtalk-turn PRIVATE src)
target_link_libraries(voidtalk-turn PRIVATE
  nlohmann_json::nlohmann_json
  CURL::libcurl
  OpenSSL::Crypto
)
target_compile_options(voidtalk-turn PRIVATE -Wall -Wextra)
