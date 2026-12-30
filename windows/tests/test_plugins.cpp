// Installs, updates, starts and removes a small plugin. test_plugins.py serves it.
#include "Plugins.h"
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include <windows.h>

using namespace tv;

#define CHECK(cond)                                                                        \
    do {                                                                                   \
        if (!(cond)) {                                                                     \
            std::fprintf(stderr, "FAIL: %s (%s:%d)\n%s\n", #cond, __FILE__, __LINE__, plugins::state().c_str()); \
            return 1;                                                                      \
        }                                                                                  \
    } while (0)

static bool stateHas(const char *text) {
    for (int i = 0; i < 150; ++i, Sleep(100))
        if (plugins::state().find(text) != std::string::npos) return true;
    return false;
}
static std::string output(const std::string &file) {
    for (int i = 0; i < 50; ++i, Sleep(100)) {
        std::ifstream in(file);
        std::string line;
        if (std::getline(in, line)) return line;
    }
    return {};
}
static void use(const std::string &base, const char *list) {
    SetEnvironmentVariableA("REMOTEAPP_PLUGINS_URL", (base + list).c_str());
}

int main(int argc, char **argv) {
    // The plugin is this program too: it writes down how it was started.
    if (argc == 4 && std::string(argv[1]) == "--plugin") {
        std::ofstream(std::getenv("OUT")) << argv[2] << '|' << argv[3] << '\n';
        return 0;
    }
    if (argc != 3) return 2;
    const std::string base = argv[1], out = argv[2];
    use(base, "1.json");
    CHECK(stateHas("\"id\":\"demo\""));
    CHECK(stateHas("\"installed\":{}"));
    CHECK(!plugins::act("install", "../demo").empty());
    CHECK(!plugins::act("erase", "demo").empty());

    CHECK(plugins::act("install", "demo").empty());
    CHECK(stateHas("\"installed\":{\"demo\":\"1.0.0\"}"));
    CHECK(output(out) == "1.0.0|a b");

    // Left running: it comes back with RemoteApp. Stopped: it does not.
    Sleep(300);
    CHECK(DeleteFileA(out.c_str()));
    plugins::startEnabled();
    CHECK(!output(out).empty());
    CHECK(plugins::act("stopped", "demo").empty());
    Sleep(300);
    CHECK(DeleteFileA(out.c_str()));
    plugins::startEnabled();
    Sleep(700);
    CHECK(GetFileAttributesA(out.c_str()) == INVALID_FILE_ATTRIBUTES);

    // A damaged download keeps the installed version.
    use(base, "bad.json");
    CHECK(plugins::act("refresh", "").empty() && stateHas("\"version\":\"1.0.1\""));
    CHECK(plugins::act("install", "demo").empty());
    CHECK(stateHas("The download is damaged."));
    CHECK(stateHas("\"installed\":{\"demo\":\"1.0.0\"}"));
    use(base, "2.json");
    CHECK(plugins::act("refresh", "").empty() && stateHas("\"version\":\"1.1.0\""));
    CHECK(plugins::act("install", "demo").empty());
    CHECK(stateHas("\"installed\":{\"demo\":\"1.1.0\"}"));

    CHECK(stateHas("\"loading\":false"));
    for (int i = 0; i < 100 && !plugins::act("remove", "demo").empty(); ++i) Sleep(100);
    CHECK(stateHas("\"installed\":{}"));
    std::puts("plugins: ok");
    return 0;
}
