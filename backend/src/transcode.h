#pragma once
#include <string>

namespace vt {

// Transcode any audio file to MP3 (22.05 kHz mono, 64 kbps — ideal for voice)
// by running the `ffmpeg` binary. Throws std::runtime_error on failure.
void transcodeToMp3(const std::string& inputPath, const std::string& outputPath);

} // namespace vt
