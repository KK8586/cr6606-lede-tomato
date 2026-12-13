/* SPDX-License-Identifier: ISC
 * Host-only validation test: cc -std=c11 -Wall -Wextra -Werror
 * tests/test_hostname.c -o test-hostname && ./test-hostname
 */
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "../package/tomato-manager/src/hostname.h"

int main(void)
{
    static const char *const valid[] = {
        "a", "Z", "0", "router", "CR6606", "my-router", "a--b", "9-router-8"
    };
    static const char *const invalid[] = {
        "", "-router", "router-", "-", "router.local", ".", "..",
        "router name", "router\n", "router\r", "router\t", "a/b", "a\\b",
        "a;b", "a&b", "a|b", "$(id)", "`id`", "a'b", "a\"b", "a_b",
        "a:b", "a=b", "a?b", "a*b", "a[b", "a#b", "a%b", "a!b",
        "\xc3\xa9", "r\xe8\xb7\xaf\xe7\x94\xb1", "\xff", "\x7f"
    };
    const char embedded_nul[] = {'r', 'o', 'u', 't', 'e', 'r', 0, 'x'};
    const char leading_nul[] = {0, 'r'};
    char boundary[65];
    size_t i;

    for (i = 0; i < sizeof(valid) / sizeof(valid[0]); i++)
        assert(tomato_hostname_valid(valid[i], strlen(valid[i])));
    for (i = 0; i < sizeof(invalid) / sizeof(invalid[0]); i++)
        assert(!tomato_hostname_valid(invalid[i], strlen(invalid[i])));
    assert(!tomato_hostname_valid(NULL, 1));
    assert(!tomato_hostname_valid(NULL, 0));
    assert(!tomato_hostname_valid(embedded_nul, sizeof(embedded_nul)));
    assert(!tomato_hostname_valid(leading_nul, sizeof(leading_nul)));
    /* Do not infer length with strlen: the prefix is valid but JSON's full
     * decoded length must reject the NUL and suffix. */
    assert(tomato_hostname_valid(embedded_nul, strlen(embedded_nul)));
    memset(boundary, 'a', sizeof(boundary));
    assert(tomato_hostname_valid(boundary, 1));
    assert(tomato_hostname_valid(boundary, 63));
    assert(!tomato_hostname_valid(boundary, 64));
    boundary[0] = '-';
    assert(!tomato_hostname_valid(boundary, 63));
    boundary[0] = 'a';
    boundary[62] = '-';
    assert(!tomato_hostname_valid(boundary, 63));
    boundary[62] = '9';
    boundary[31] = '-';
    assert(tomato_hostname_valid(boundary, 63));
    puts("hostname validation tests passed");
    return 0;
}
