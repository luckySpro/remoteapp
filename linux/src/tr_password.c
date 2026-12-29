#include "tr_settings.h"

#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <stdio.h>
#include <string.h>

#define TR_PASSWORD_ROUNDS 100000
#define TR_PASSWORD_BYTES 32

static void to_hex(const uint8_t *in, size_t len, char *out) {
    for (size_t i = 0; i < len; ++i) snprintf(out + i * 2, 3, "%02x", in[i]);
}

bool tr_session_secret(char *out, size_t cap) {
    uint8_t raw[16];
    if (!out || cap < sizeof(raw) * 2 + 1 || RAND_bytes(raw, sizeof(raw)) != 1) return false;
    to_hex(raw, sizeof(raw), out);
    return true;
}

/* rounds$salt$hash; the salt goes in as its hex text. */
static bool password_hash(const char *password, const char *salt, int rounds, char out[TR_PASSWORD_BYTES * 2 + 1]) {
    uint8_t key[TR_PASSWORD_BYTES];
    if (PKCS5_PBKDF2_HMAC(password, (int)strlen(password), (const unsigned char *)salt, (int)strlen(salt),
                          rounds, EVP_sha256(), sizeof(key), key) != 1) return false;
    to_hex(key, sizeof(key), out);
    return true;
}

bool tr_password_record(const char *password, char *out, size_t cap) {
    size_t len = password ? strlen(password) : 0;
    char salt[33], hash[TR_PASSWORD_BYTES * 2 + 1];
    if (len < TR_PASSWORD_MIN || len > TR_PASSWORD_MAX || !tr_session_secret(salt, sizeof(salt)) ||
        !password_hash(password, salt, TR_PASSWORD_ROUNDS, hash)) return false;
    int n = snprintf(out, cap, "%d$%s$%s", TR_PASSWORD_ROUNDS, salt, hash);
    return n > 0 && (size_t)n < cap;
}

bool tr_password_matches(const char *password, const char *record) {
    int rounds = 0;
    char salt[65] = {0}, want[TR_PASSWORD_BYTES * 2 + 1] = {0}, got[TR_PASSWORD_BYTES * 2 + 1];
    size_t len = password ? strlen(password) : 0;
    if (!record || len < TR_PASSWORD_MIN || len > TR_PASSWORD_MAX ||
        sscanf(record, "%d$%64[0-9a-f]$%64[0-9a-f]", &rounds, salt, want) != 3 ||
        rounds < 1000 || rounds > 10000000 || strlen(want) != sizeof(want) - 1 ||
        !password_hash(password, salt, rounds, got)) return false;
    return CRYPTO_memcmp(want, got, sizeof(got)) == 0;
}
