/* Installs, updates, starts and removes a small plugin from a local web server. */
#include "host/tr_plugins.h"

#include <arpa/inet.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define CHECK(cond) do { if (!(cond)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); goto done; } } while (0)

static void nap(int ms) { nanosleep(&(struct timespec){ms / 1000, (ms % 1000) * 1000000L}, NULL); }

static bool shell(const char *cmd) { return system(cmd) == 0; }

/* Waits until the state contains `text`. */
static bool state_has(const char *text) {
    for (int i = 0; i < 100; ++i) {
        size_t len = 0;
        char *json = tr_plugins_state(&len);
        bool found = json && strlen(json) == len && strstr(json, text);
        if (i == 99) fprintf(stderr, "state: %s\n", json ? json : "null");
        free(json);
        if (found) return true;
        nap(100);
    }
    return false;
}

static bool file_becomes(const char *cmd) {
    for (int i = 0; i < 50; ++i, nap(100)) if (shell(cmd)) return true;
    return false;
}

static const char k_publish[] =
    "set -e; cd www; rm -rf pkg; mkdir pkg; printf '#!/bin/sh\\necho \"$1 $2 $PWD\" > \"$OUT\"\\n' > pkg/run; chmod +x pkg/run;"
    "tar -czf p.tar.gz pkg; sum=$(sha256sum p.tar.gz | cut -d' ' -f1); [ -z \"$BAD\" ] || sum=$(printf %064d 0);"
    "entry='{\"version\":\"'$V'\",\"url\":\"http://127.0.0.1:'$PORT'/p.tar.gz\",\"sha256\":\"'$sum'\",\"size\":'$(stat -c %s p.tar.gz)',\"run\":[\"pkg/run\",\"'$V'\",\"a b\"]}';"
    "printf '{\"plugins\":[{\"id\":\"demo\",\"platforms\":{\"linux-x64\":%s,\"linux-arm64\":%s}},{\"id\":\"other\",\"platforms\":{}}]}' \"$entry\" \"$entry\" > plugins.json";

int main(void) {
    char dir[] = "/tmp/remoteapp-plugins-XXXXXX";
    if (!mkdtemp(dir) || chdir(dir) != 0 || !shell("mkdir www")) return 1;
    int probe = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in addr = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    socklen_t size = sizeof(addr);
    if (bind(probe, (struct sockaddr *)&addr, size) != 0 || getsockname(probe, (struct sockaddr *)&addr, &size) != 0) return 1;
    close(probe);
    char port[16], url[96], out[96];
    snprintf(port, sizeof(port), "%d", ntohs(addr.sin_port));
    snprintf(url, sizeof(url), "http://127.0.0.1:%s/plugins.json", port);
    snprintf(out, sizeof(out), "%s/out", dir);
    setenv("PORT", port, 1);
    setenv("OUT", out, 1);
    setenv("XDG_DATA_HOME", dir, 1);
    setenv("REMOTEAPP_PLUGINS_URL", url, 1);
    setenv("V", "1.0.0", 1);
    int result = 1;
    pid_t server = fork();
    if (server == 0) {
        if (!freopen("/dev/null", "w", stderr)) _exit(1);
        execlp("python3", "python3", "-m", "http.server", port, "--bind", "127.0.0.1", "--directory", "www", (char *)NULL);
        _exit(127);
    }
    CHECK(shell(k_publish));
    CHECK(file_becomes("curl -fs http://127.0.0.1:$PORT/plugins.json >/dev/null"));
    CHECK(state_has("\"id\":\"demo\""));
    CHECK(state_has("\"installed\":{}"));
    CHECK(tr_plugins_act("install", "../demo") != NULL);
    CHECK(tr_plugins_act("install", "demo.on") != NULL);
    CHECK(tr_plugins_act("erase", "demo") != NULL);

    CHECK(tr_plugins_act("install", "demo") == NULL);
    CHECK(state_has("\"installed\":{\"demo\":\"1.0.0\"}"));
    CHECK(file_becomes("grep -q '^1.0.0 a b /.*/remoteapp/plugins/demo$' \"$OUT\""));

    /* Left running: it comes back with RemoteApp. Stopped: it does not. */
    CHECK(shell("rm \"$OUT\""));
    tr_plugins_start_enabled();
    CHECK(file_becomes("test -s \"$OUT\""));
    CHECK(tr_plugins_act("stopped", "demo") == NULL);
    CHECK(shell("rm \"$OUT\""));
    tr_plugins_start_enabled();
    nap(500);
    CHECK(shell("test ! -e \"$OUT\""));

    /* A damaged download keeps the installed version. */
    setenv("V", "1.1.0", 1);
    setenv("BAD", "1", 1);
    CHECK(shell(k_publish) && tr_plugins_act("refresh", NULL) == NULL && state_has("\"version\":\"1.1.0\""));
    CHECK(tr_plugins_act("install", "demo") == NULL);
    CHECK(state_has("\"failed\":{\"id\":\"demo\",\"error\":\"The download is damaged.\"}"));
    CHECK(state_has("\"installed\":{\"demo\":\"1.0.0\"}"));
    unsetenv("BAD");
    CHECK(shell(k_publish) && tr_plugins_act("refresh", NULL) == NULL && state_has("\"loading\":false"));
    CHECK(tr_plugins_act("install", "demo") == NULL);
    CHECK(state_has("\"installed\":{\"demo\":\"1.1.0\"}"));

    CHECK(tr_plugins_act("install", "other") == NULL);
    CHECK(state_has("not available for this computer"));
    CHECK(tr_plugins_act("remove", "demo") == NULL);
    CHECK(state_has("\"installed\":{}"));
    CHECK(shell("test -z \"$(ls -A remoteapp/plugins)\""));
    result = 0;
    puts("plugins: ok");
    fflush(stdout);
done:
    kill(server, SIGTERM);
    waitpid(server, NULL, 0);
    if (chdir("/") == 0) execlp("sh", "sh", "-c", "rm -rf -- \"$1\"; exit \"$2\"", "sh", dir, result ? "1" : "0", (char *)NULL);
    return result;
}
