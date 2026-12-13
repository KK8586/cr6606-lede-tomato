/* SPDX-License-Identifier: ISC
 * rpcd exec plugin: /usr/libexec/rpcd/tomato.manager
 * No shell, generic UCI proxy, password implementation or token logging.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <shadow.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

#include <json-c/json.h>
#include <libubox/blobmsg.h>
#include <libubus.h>
#include <uci.h>

#include "hostname.h"

#define INPUT_LIMIT 4096
#define SYSTEM_PATH "/etc/config/system"
#define LOCK_PATH "/var/lock/tomato-manager.lock"

struct observed {
    char *hostname;
    char runtime[256];
    bool runtime_valid;
};

static void reply(bool ok, const char *error, const struct observed *state)
{
    struct json_object *out = json_object_new_object();

    if (!out) {
        puts("{\"ok\":false,\"error\":\"Out of memory\"}");
        return;
    }
    json_object_object_add(out, "ok", json_object_new_boolean(ok));
    if (error)
        json_object_object_add(out, "error", json_object_new_string(error));
    if (state) {
        json_object_object_add(out, "hostname", state->hostname ?
                               json_object_new_string(state->hostname) : NULL);
        json_object_object_add(out, "runtime", state->runtime_valid ?
                               json_object_new_string(state->runtime) : NULL);
    }
    puts(json_object_to_json_string_ext(out, JSON_C_TO_STRING_PLAIN));
    json_object_put(out);
}

static bool json_space(unsigned char c)
{
    return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

/* Count top-level pairs to reject duplicate keys hidden by JSON-C's map.
 * Reject escaped NUL even in keys (JSON-C keys are C strings). Conservative
 * rejection of a literal escaped-backslash-u0000 sequence is also harmless.
 * Full grammar validation is performed by JSON-C below.
 */
static bool input_shape(const char *input, size_t length, size_t *pairs)
{
    size_t i;
    unsigned int depth = 0;
    bool quoted = false, escaped = false;

    *pairs = 0;
    for (i = 0; i < length; i++) {
        unsigned char c = (unsigned char)input[i];
        if (c == 0)
            return false;
        if (c == '\\' && i + 5 < length && input[i + 1] == 'u' &&
            memcmp(input + i + 2, "0000", 4) == 0)
            return false;
        if (quoted) {
            if (escaped)
                escaped = false;
            else if (c == '\\')
                escaped = true;
            else if (c == '"')
                quoted = false;
            continue;
        }
        if (c == '"')
            quoted = true;
        else if (c == '{' || c == '[')
            depth++;
        else if (c == '}' || c == ']') {
            if (!depth)
                return false;
            depth--;
        } else if (c == ':' && depth == 1)
            (*pairs)++;
    }
    return !quoted && depth == 0;
}

static struct json_object *read_input(void)
{
    char input[INPUT_LIMIT + 2];
    size_t length, end, pairs;
    struct json_tokener *tok;
    struct json_object *object;
    bool valid;

    length = fread(input, 1, INPUT_LIMIT + 1, stdin);
    if (ferror(stdin) || length == 0 || length > INPUT_LIMIT ||
        !input_shape(input, length, &pairs))
        return NULL;
    input[length] = '\0';
    tok = json_tokener_new_ex(8);
    if (!tok)
        return NULL;
    json_tokener_set_flags(tok, JSON_TOKENER_STRICT | JSON_TOKENER_VALIDATE_UTF8);
    object = json_tokener_parse_ex(tok, input, (int)length);
    end = json_tokener_get_parse_end(tok);
    while (end < length && json_space((unsigned char)input[end]))
        end++;
    valid = json_tokener_get_error(tok) == json_tokener_success &&
            end == length && object &&
            json_object_is_type(object, json_type_object) &&
            pairs == (size_t)json_object_object_length(object);
    json_tokener_free(tok);
    if (!valid) {
        if (object)
            json_object_put(object);
        return NULL;
    }
    return object;
}

static bool valid_sid(struct json_object *value)
{
    const char *sid;
    size_t i;
    bool nonzero = false;

    if (!value || !json_object_is_type(value, json_type_string) ||
        json_object_get_string_len(value) != 32)
        return false;
    sid = json_object_get_string(value);
    for (i = 0; i < 32; i++) {
        unsigned char c = (unsigned char)sid[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') ||
              (c >= 'A' && c <= 'F')))
            return false;
        nonzero |= c != '0';
    }
    return nonzero;
}

struct access_result {
    bool seen;
    bool allowed;
};

static void access_reply(struct ubus_request *request, int type,
                         struct blob_attr *message)
{
    struct access_result *result = request->priv;
    struct blob_attr *field;
    int remaining;
    unsigned int count = 0;
    bool allowed = false;
    (void)type;

    /* Multiple/malformed replies must never turn denial into permission. */
    if (result->seen) {
        result->allowed = false;
        return;
    }
    result->seen = true;
    if (!message)
        return;
    blobmsg_for_each_attr(field, message, remaining) {
        if (strcmp(blobmsg_name(field), "access") != 0)
            continue;
        count++;
        if (blobmsg_type(field) == BLOBMSG_TYPE_BOOL &&
            blobmsg_get_u8(field) == 1)
            allowed = true;
    }
    result->allowed = count == 1 && allowed;
}

static bool root_password_configured(void)
{
    struct spwd *entry = getspnam("root");
    bool configured = entry && entry->sp_pwdp && entry->sp_pwdp[0] != '\0' &&
                      entry->sp_pwdp[0] != '!' && entry->sp_pwdp[0] != '*';

    endspent();
    return configured;
}

static bool permitted(const char *sid, const char *method)
{
    struct ubus_context *bus;
    struct blob_buf args = {0};
    struct access_result result = {0};
    uint32_t id;
    int status;

    bus = ubus_connect(NULL);
    if (!bus)
        return false;
    if (ubus_lookup_id(bus, "session", &id) != 0) {
        ubus_free(bus);
        return false;
    }
    blob_buf_init(&args, 0);
    if (!args.head ||
        blobmsg_add_string(&args, "ubus_rpc_session", sid) != 0 ||
        blobmsg_add_string(&args, "scope", "ubus") != 0 ||
        blobmsg_add_string(&args, "object", "tomato.manager") != 0 ||
        blobmsg_add_string(&args, "function", method) != 0) {
        blob_buf_free(&args);
        ubus_free(bus);
        return false;
    }
    status = ubus_invoke(bus, id, "access", args.head, access_reply,
                         &result, 3000);
    blob_buf_free(&args);
    ubus_free(bus);
    return status == 0 && result.seen && result.allowed;
}

/* Absolute path deliberately disables UCI delta loading. In the locked UCI
 * 66127cd file.c, uci_file_load() sets has_delta=false for '/' paths;
 * delta.c:uci_load_delta() then returns without opening any delta files.
 */
static const char *load_system(struct uci_context *ctx,
                               struct uci_package **package,
                               struct uci_section **section)
{
    struct uci_element *element;

    *section = NULL;
    if (uci_load(ctx, SYSTEM_PATH, package) != UCI_OK)
        return "Cannot read persisted system configuration";
    if ((*package)->has_delta)
        return "Unexpected configuration delta state";
    uci_foreach_element(&(*package)->sections, element) {
        struct uci_section *candidate = uci_to_section(element);
        if (strcmp(candidate->type, "system") != 0)
            continue;
        if (*section)
            return "Ambiguous system configuration";
        *section = candidate;
    }
    return *section ? NULL : "Missing system configuration";
}

static const char *observe(struct observed *state)
{
    struct uci_context *ctx;
    struct uci_package *package = NULL;
    struct uci_section *section;
    struct uci_option *option;
    const char *error;

    free(state->hostname);
    state->hostname = NULL;
    memset(state->runtime, 0, sizeof(state->runtime));
    state->runtime_valid = gethostname(state->runtime, sizeof(state->runtime)) == 0 &&
                           memchr(state->runtime, 0, sizeof(state->runtime)) != NULL;
    ctx = uci_alloc_context();
    if (!ctx)
        return "Out of memory";
    ctx->flags &= ~UCI_FLAG_PERROR;
    error = load_system(ctx, &package, &section);
    if (!error) {
        option = uci_lookup_option(ctx, section, "hostname");
        if (!option || option->type != UCI_TYPE_STRING)
            error = "Missing persisted hostname";
        else {
            state->hostname = strdup(option->v.string);
            if (!state->hostname)
                error = "Out of memory";
        }
    }
    uci_free_context(ctx);
    if (!error && !state->runtime_valid)
        error = "Cannot read runtime hostname";
    return error;
}

static void get_hostname(void)
{
    struct observed state = {0};
    const char *error = observe(&state);

    if (!error && strcmp(state.hostname, state.runtime) != 0)
        error = "Persisted and runtime hostname differ";
    reply(error == NULL, error, &state);
    free(state.hostname);
}

static void set_hostname(const char *hostname, size_t length)
{
    struct uci_context *ctx = NULL;
    struct uci_package *package = NULL;
    struct uci_section *section;
    struct uci_ptr ptr = {0};
    struct observed state = {0};
    struct stat lock_stat;
    const char *error = NULL, *read_error;
    int lock_fd;

    lock_fd = open(LOCK_PATH, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (lock_fd < 0) {
        reply(false, "Cannot open hostname lock", NULL);
        return;
    }
    if (fstat(lock_fd, &lock_stat) != 0 || !S_ISREG(lock_stat.st_mode) ||
        lock_stat.st_uid != 0 || flock(lock_fd, LOCK_EX | LOCK_NB) != 0) {
        close(lock_fd);
        reply(false, "Cannot acquire hostname lock", NULL);
        return;
    }
    ctx = uci_alloc_context();
    if (!ctx) {
        error = "Out of memory";
        goto done;
    }
    ctx->flags &= ~UCI_FLAG_PERROR;
    error = load_system(ctx, &package, &section);
    if (error)
        goto done;
    ptr.p = package;
    ptr.s = section;
    ptr.package = package->e.name;
    ptr.section = section->e.name;
    ptr.option = "hostname";
    ptr.value = hostname;
    if (uci_set(ctx, &ptr) != UCI_OK) {
        error = "Cannot update hostname configuration";
        goto done;
    }
    if (uci_commit(ctx, &package, true) != UCI_OK) {
        error = "Cannot commit hostname configuration";
        goto done;
    }
    if (sethostname(hostname, length) != 0)
        error = "Hostname committed but runtime update failed";

done:
    if (ctx)
        uci_free_context(ctx);
    /* Reload the disk, never report the in-memory UCI value as persisted.
     * On partial failure return actual observed state; do not silently roll
     * back a commit or pretend the operation had no effect.
     */
    read_error = observe(&state);
    if (!error)
        error = read_error;
    if (!error && (strcmp(state.hostname, hostname) != 0 ||
                   strcmp(state.runtime, hostname) != 0))
        error = "Hostname verification failed after commit";
    reply(error == NULL, error, &state);
    free(state.hostname);
    close(lock_fd);
}

int main(int argc, char **argv)
{
    struct json_object *input, *sid = NULL, *name = NULL;
    const char *method;
    bool writing;
    size_t length = 0;

    if (argc == 2 && strcmp(argv[1], "list") == 0) {
        puts("{\"get_hostname\":{},\"set_hostname\":{\"hostname\":\"\"}}");
        return 0;
    }
    if (argc != 3 || strcmp(argv[1], "call") != 0 ||
        (strcmp(argv[2], "get_hostname") != 0 &&
         strcmp(argv[2], "set_hostname") != 0)) {
        reply(false, "Unsupported invocation", NULL);
        return 0;
    }
    method = argv[2];
    writing = strcmp(method, "set_hostname") == 0;
    input = read_input();
    if (!input) {
        reply(false, "Invalid JSON request", NULL);
        return 0;
    }
    if ((size_t)json_object_object_length(input) != (writing ? 2U : 1U) ||
        !json_object_object_get_ex(input, "ubus_rpc_session", &sid) ||
        !valid_sid(sid) ||
        (writing && !json_object_object_get_ex(input, "hostname", &name))) {
        reply(false, "Invalid request fields", NULL);
        json_object_put(input);
        return 0;
    }
    if (writing) {
        if (!name || !json_object_is_type(name, json_type_string)) {
            reply(false, "Invalid hostname", NULL);
            json_object_put(input);
            return 0;
        }
        length = (size_t)json_object_get_string_len(name);
        if (!tomato_hostname_valid(json_object_get_string(name), length)) {
            reply(false, "Invalid hostname", NULL);
            json_object_put(input);
            return 0;
        }
    }
    if (!root_password_configured())
        reply(false, "Root password is not configured or account is locked", NULL);
    else if (!permitted(json_object_get_string(sid), method))
        reply(false, "Permission denied", NULL);
    else if (writing)
        set_hostname(json_object_get_string(name), length);
    else
        get_hostname();
    json_object_put(input);
    return 0;
}
