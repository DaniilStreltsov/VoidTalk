#include "transcode.h"

#include <cerrno>
#include <cstdio>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <vector>

#include <fcntl.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

namespace vt {

void transcodeToMp3(const std::string& inputPath, const std::string& outputPath) {
  const std::string logPath = outputPath + ".ffmpeg.log";

  // Arguments are passed as an argv array (no shell), so file names can never
  // be interpreted as shell commands.
  std::vector<std::string> args = {
      "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
      "-i", inputPath,
      "-vn", "-ar", "22050", "-ac", "1", "-b:a", "64k",
      "-f", "mp3", outputPath,
  };
  std::vector<char*> argv;
  for (auto& a : args) argv.push_back(a.data());
  argv.push_back(nullptr);

  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
  posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, "/dev/null", O_WRONLY, 0);
  posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, logPath.c_str(),
                                   O_WRONLY | O_CREAT | O_TRUNC, 0644);

  pid_t pid = 0;
  int rc = posix_spawnp(&pid, "ffmpeg", &actions, nullptr, argv.data(), environ);
  posix_spawn_file_actions_destroy(&actions);
  if (rc != 0) {
    std::remove(logPath.c_str());
    throw std::runtime_error("failed to start ffmpeg (is it installed?), errno " + std::to_string(rc));
  }

  int status = 0;
  while (waitpid(pid, &status, 0) < 0) {
    if (errno != EINTR) break;
  }

  std::ifstream logFile(logPath);
  std::stringstream log;
  log << logFile.rdbuf();
  std::remove(logPath.c_str());

  if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
    throw std::runtime_error("ffmpeg failed: " + log.str());
  }
}

} // namespace vt
