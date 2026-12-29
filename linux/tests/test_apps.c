#include "apps/tr_apps.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } } while (0)

static void test_ids(void) {
    CHECK(tr_apps_is_window_id("win:1f"));
    CHECK(!tr_apps_is_window_id("win:"));
    CHECK(!tr_apps_is_window_id("HEADLESS-1"));
    CHECK(!tr_apps_is_window_id("win:1] kill"));
    CHECK(!tr_apps_is_window_id("win:1;exec"));
}

static void test_sway(void) {
    const char *json =
        "{\"type\":\"root\",\"nodes\":["
        "{\"type\":\"output\",\"name\":\"__i3\",\"rect\":{\"x\":0,\"y\":0,\"width\":9,\"height\":9},\"nodes\":["
        "{\"type\":\"con\",\"id\":2,\"pid\":5,\"name\":\"hidden\",\"app_id\":\"h\",\"rect\":{\"x\":0,\"y\":0,\"width\":99,\"height\":99}}]},"
        "{\"type\":\"output\",\"name\":\"DP-2\",\"rect\":{\"x\":1920,\"y\":0,\"width\":1280,\"height\":720},\"nodes\":["
        "{\"type\":\"workspace\",\"name\":\"1\",\"nodes\":["
        "{\"type\":\"con\",\"id\":31,\"pid\":77,\"focused\":true,\"name\":\"notes\",\"app_id\":\"foot\","
        "\"rect\":{\"x\":2000,\"y\":100,\"width\":640,\"height\":400}}],"
        "\"floating_nodes\":[{\"type\":\"floating_con\",\"id\":32,\"pid\":78,\"name\":null,\"app_id\":null,"
        "\"window_properties\":{\"class\":\"Gimp\"},\"rect\":{\"x\":1900,\"y\":-10,\"width\":200,\"height\":100}}]}]}]}";
    tr_app_window_t w[8];
    CHECK(tr_apps_parse_sway_tree(json, strlen(json), w, 8) == 2);
    CHECK(strcmp(w[0].id, "win:1f") == 0 && strcmp(w[0].output, "DP-2") == 0 && w[0].focused);
    CHECK(w[0].region.x == 80 && w[0].region.y == 100 && w[0].region.w == 640 && w[0].output_w == 1280);
    CHECK(strcmp(w[1].app_id, "Gimp") == 0 && strcmp(w[1].title, "Gimp") == 0);
    CHECK(w[1].region.x == 0 && w[1].region.y == 0 && w[1].region.w == 180 && w[1].region.h == 90);
    CHECK(tr_apps_parse_sway_tree("nope", 4, w, 8) == -1);
}

static void test_hypr(void) {
    const char *cl = "[{\"address\":\"0x55ab\",\"mapped\":true,\"hidden\":false,\"at\":[2020,30],\"size\":[600,400],"
                     "\"monitor\":1,\"class\":\"kitty\",\"title\":\"~\",\"pid\":9,\"focusHistoryID\":0},"
                     "{\"address\":\"0x1;x\",\"mapped\":true,\"at\":[2020,30],\"size\":[600,400],\"monitor\":1}]";
    const char *mo = "[{\"id\":1,\"name\":\"eDP-1\",\"x\":2000,\"y\":0,\"width\":2560,\"height\":1600,\"scale\":2.0,\"transform\":0}]";
    tr_app_window_t w[8];
    CHECK(tr_apps_parse_hypr(cl, strlen(cl), mo, strlen(mo), w, 8) == 1);
    CHECK(strcmp(w[0].id, "win:55ab") == 0 && strcmp(w[0].output, "eDP-1") == 0 && w[0].focused);
    CHECK(w[0].region.x == 20 && w[0].region.y == 30 && w[0].output_w == 1280 && w[0].output_h == 800);
}

static void test_exec(void) {
    char buf[256];
    const char *argv[8];
    CHECK(tr_apps_split_exec("\"/opt/My App/run\" --name=\"a b\" %U 100%%", buf, sizeof(buf), argv, 8) == 3);
    CHECK(strcmp(argv[0], "/opt/My App/run") == 0 && strcmp(argv[1], "--name=a b") == 0);
    CHECK(strcmp(argv[2], "100%") == 0 && !argv[3]);
    CHECK(tr_apps_split_exec("\"open", buf, sizeof(buf), argv, 8) == -1);
}

int main(void) {
    test_ids();
    test_sway();
    test_hypr();
    test_exec();
    puts("ok");
    return 0;
}
