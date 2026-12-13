/* SPDX-License-Identifier: ISC */
#ifndef TOMATO_MANAGER_HOSTNAME_H
#define TOMATO_MANAGER_HOSTNAME_H

#include <stdbool.h>
#include <stddef.h>

/* Length is authoritative: JSON strings may contain embedded NUL bytes. */
static inline bool tomato_hostname_valid(const char *name, size_t length)
{
    size_t i;

    if (!name || length == 0 || length > 63)
        return false;
    for (i = 0; i < length; i++) {
        unsigned char c = (unsigned char)name[i];
        bool alnum = (c >= 'a' && c <= 'z') ||
                     (c >= 'A' && c <= 'Z') ||
                     (c >= '0' && c <= '9');

        if (!alnum && !(c == '-' && i > 0 && i + 1 < length))
            return false;
    }
    return true;
}

#endif
