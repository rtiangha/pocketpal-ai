// Forwards the process's stderr to logcat (tag "PocketPalStderr").
//
// llama.rn's ggml log callback defaults to stderr, which Android discards, so the llama.cpp and
// ggml-opencl messages (device selection, offload counts, kernel build errors) never reach
// logcat. The JS-side native-log listener is asynchronous and loses the last lines before a
// crash, so this pipe + reader thread forwards the text synchronously.
//
// A diagnostic aid, not a feature: it logs everything llama.cpp prints, model file names
// included. Drop this file (and its entry in CMakeLists.txt) to switch it off. It runs when
// libappmodules.so is loaded.

#include <android/log.h>
#include <pthread.h>
#include <unistd.h>

#include <cstdint>
#include <string>

namespace {

void* stderrPump(void* arg) {
    const int fd = static_cast<int>(reinterpret_cast<intptr_t>(arg));
    char buf[2048];
    std::string line;
    ssize_t n;
    while ((n = read(fd, buf, sizeof(buf))) > 0) {
        for (ssize_t i = 0; i < n; ++i) {
            if (buf[i] == '\n') {
                if (!line.empty()) {
                    __android_log_write(ANDROID_LOG_INFO, "PocketPalStderr", line.c_str());
                    line.clear();
                }
            } else if (buf[i] != '\r') {
                line.push_back(buf[i]);
            }
        }
        // Flush a partial line too: the process may exit before a newline arrives.
        if (!line.empty()) {
            __android_log_write(ANDROID_LOG_INFO, "PocketPalStderr", line.c_str());
            line.clear();
        }
    }
    return nullptr;
}

__attribute__((constructor)) void redirectStderrToLogcat() {
    int fds[2];
    if (pipe(fds) != 0) {
        return;
    }
    if (dup2(fds[1], STDERR_FILENO) < 0) {
        close(fds[0]);
        close(fds[1]);
        return;
    }
    close(fds[1]);  // STDERR_FILENO now holds the only write end.
    pthread_t thread;
    if (pthread_create(&thread, nullptr, stderrPump,
                       reinterpret_cast<void*>(static_cast<intptr_t>(fds[0]))) == 0) {
        pthread_detach(thread);
    } else {
        close(fds[0]);
    }
}

}  // namespace
