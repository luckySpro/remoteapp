#pragma once

#include "tr_json.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TR_DIRECT_DEFAULT_PORT 7544
#define TR_PASSWORD_RECORD_CAP 128
#define TR_PASSWORD_MIN 8
#define TR_PASSWORD_MAX 128
#define TR_LOCAL_KEY_HEADER "X-RemoteApp-Local"
#define TR_LOCAL_KEY_BYTES 32
#define TR_LOCAL_KEY_HEX_LEN (TR_LOCAL_KEY_BYTES * 2)

typedef struct {
    bool enabled;
    bool has_enabled;
    uint16_t port;
    char token[65];         /* what a signed-in browser keeps in its cookie; also in the QR link */
    bool tailnet_open;      /* Tailscale devices connect without a password */
    bool chosen;            /* the user has picked a password or password-free access */
    char password[TR_PASSWORD_RECORD_CAP]; /* salted hash, empty when no password is set */
} tr_direct_settings_t;

bool tr_settings_config_dir(char *out, size_t cap);
bool tr_settings_path(char *out, size_t cap);
bool tr_settings_local_key_path(char *out, size_t cap);
bool tr_settings_is_valid_local_key(const char *key);
bool tr_settings_write_local_key(const char *key);
bool tr_settings_read_local_key(char *out, size_t cap);
void tr_settings_remove_local_key(const char *expected_key);
int tr_settings_lock_acquire(const char *path);
void tr_settings_lock_release(int lock_fd);
bool tr_settings_write_atomic_0600(const char *path, const char *data, size_t len);

bool tr_settings_is_valid_direct_port(int port, uint16_t host_port);
bool tr_settings_parse_direct_port_jv(const tr_jv_t *v, uint16_t host_port, uint16_t *port_out);

void tr_settings_load_direct(tr_direct_settings_t *out);
bool tr_settings_resolve_direct_enabled(const tr_direct_settings_t *cfg, bool tailscale_installed);
bool tr_settings_save_direct(const tr_direct_settings_t *cfg);

/** Salted PBKDF2-SHA256 record of a connection password. False if its length is outside MIN..MAX bytes. */
bool tr_password_record(const char *password, char *out, size_t cap);
bool tr_password_matches(const char *password, const char *record);
/** 32 random hex digits. */
bool tr_session_secret(char *out, size_t cap);

bool tr_settings_load_share_tab_is_direct(void);
bool tr_settings_save_share_tab_is_direct(bool is_direct);

bool tr_settings_is_valid_device_id(const char *s);
bool tr_settings_load_or_create_device_id(char *out, size_t cap);

#ifdef __cplusplus
}
#endif
