#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#define PROXY_TIMEOUT_MS 15000

struct proxy_cfg {
    int enabled;
    int http;
    char host[256];
    char port[8];
    char user[256];
    char pass[256];
};

static int (*real_connect)(int, const struct sockaddr *, socklen_t);
static struct proxy_cfg cfg;

static long long now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

__attribute__((constructor))
static void shim_init(void) {
    real_connect = dlsym(RTLD_NEXT, "connect");
    const char *mode = getenv("MCH_PROXY_MODE");
    if (!mode || !*mode) return;
    if (strcmp(mode, "socks5") == 0) cfg.http = 0;
    else if (strcmp(mode, "http") == 0) cfg.http = 1;
    else return;
    const char *host = getenv("MCH_PROXY_HOST");
    const char *port = getenv("MCH_PROXY_PORT");
    if (!host || !*host || !port || !*port) return;
    if (strlen(host) >= sizeof(cfg.host) || strlen(port) >= sizeof(cfg.port)) return;
    strcpy(cfg.host, host);
    strcpy(cfg.port, port);
    const char *user = getenv("MCH_PROXY_USER");
    const char *pass = getenv("MCH_PROXY_PASS");
    if (user) { if (strlen(user) >= sizeof(cfg.user)) return; strcpy(cfg.user, user); }
    if (pass) { if (strlen(pass) >= sizeof(cfg.pass)) return; strcpy(cfg.pass, pass); }
    cfg.enabled = 1;
}

static int wait_fd(int fd, short events, long long deadline) {
    for (;;) {
        long long remaining = deadline - now_ms();
        if (remaining <= 0) { errno = ETIMEDOUT; return -1; }
        struct pollfd pfd = { .fd = fd, .events = events };
        int rc = poll(&pfd, 1, (int)remaining);
        if (rc > 0) {
            if (pfd.revents & (POLLERR | POLLHUP | POLLNVAL)) { errno = ECONNRESET; return -1; }
            if (pfd.revents & events) return 0;
            continue;
        }
        if (rc == 0) { errno = ETIMEDOUT; return -1; }
        if (errno != EINTR) return -1;
    }
}

static int send_all(int fd, const void *buf, size_t len, long long deadline) {
    const unsigned char *p = buf;
    while (len > 0) {
        ssize_t n = send(fd, p, len, MSG_NOSIGNAL);
        if (n > 0) { p += n; len -= (size_t)n; continue; }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            if (wait_fd(fd, POLLOUT, deadline) < 0) return -1;
            continue;
        }
        if (n == 0) errno = EPIPE;
        return -1;
    }
    return 0;
}

static int recv_all(int fd, void *buf, size_t len, long long deadline) {
    unsigned char *p = buf;
    while (len > 0) {
        ssize_t n = recv(fd, p, len, 0);
        if (n > 0) { p += n; len -= (size_t)n; continue; }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            if (wait_fd(fd, POLLIN, deadline) < 0) return -1;
            continue;
        }
        if (n == 0) errno = ECONNRESET;
        return -1;
    }
    return 0;
}

static int is_loopback(const struct sockaddr *addr) {
    if (addr->sa_family == AF_INET) {
        const struct sockaddr_in *in = (const struct sockaddr_in *)addr;
        return (ntohl(in->sin_addr.s_addr) >> 24) == 127;
    }
    if (addr->sa_family == AF_INET6) {
        const struct sockaddr_in6 *in6 = (const struct sockaddr_in6 *)addr;
        if (IN6_IS_ADDR_LOOPBACK(&in6->sin6_addr)) return 1;
        if (IN6_IS_ADDR_V4MAPPED(&in6->sin6_addr) && in6->sin6_addr.s6_addr[12] == 127) return 1;
    }
    return 0;
}

static int connect_proxy_socket(int family, long long deadline) {
    struct addrinfo hints;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    struct addrinfo *res = NULL;
    if (getaddrinfo(cfg.host, cfg.port, &hints, &res) != 0 || !res) {
        errno = EHOSTUNREACH;
        return -1;
    }
    struct addrinfo *chosen = NULL;
    for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
        if (ai->ai_family == family) { chosen = ai; break; }
    }
    if (!chosen) {
        for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
            if (ai->ai_family == AF_INET || ai->ai_family == AF_INET6) { chosen = ai; break; }
        }
    }
    if (!chosen) { freeaddrinfo(res); errno = EHOSTUNREACH; return -2; }
    int fd = socket(chosen->ai_family, SOCK_STREAM, 0);
    if (fd < 0) { freeaddrinfo(res); return -1; }
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    int rc = real_connect(fd, chosen->ai_addr, chosen->ai_addrlen);
    if (rc < 0 && errno == EINPROGRESS) {
        if (wait_fd(fd, POLLOUT, deadline) == 0) {
            int err = 0; socklen_t errlen = sizeof(err);
            if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &errlen) == 0 && err == 0) rc = 0;
            else errno = err ? err : ECONNREFUSED;
        }
    }
    freeaddrinfo(res);
    if (rc < 0) { int saved = errno; close(fd); errno = saved; return -1; }
    return fd;
}

static int socks5_handshake(int fd, const struct sockaddr *addr, long long deadline) {
    unsigned char methods[3];
    size_t nmethods = 0;
    int need_auth = cfg.user[0] || cfg.pass[0];
    methods[nmethods++] = 0x00;
    if (need_auth) methods[nmethods++] = 0x02;
    unsigned char greeting[4] = { 0x05, (unsigned char)nmethods, 0, 0 };
    memcpy(greeting + 2, methods, nmethods);
    if (send_all(fd, greeting, 2 + nmethods, deadline) < 0) return -1;
    unsigned char choice[2];
    if (recv_all(fd, choice, 2, deadline) < 0) return -1;
    if (choice[0] != 0x05 || choice[1] == 0xFF) { errno = EACCES; return -1; }
    if (choice[1] == 0x02) {
        if (!need_auth) { errno = EACCES; return -1; }
        size_t ulen = strlen(cfg.user), plen = strlen(cfg.pass);
        unsigned char auth[3 + 255 + 255];
        auth[0] = 0x01;
        auth[1] = (unsigned char)ulen;
        memcpy(auth + 2, cfg.user, ulen);
        auth[2 + ulen] = (unsigned char)plen;
        memcpy(auth + 3 + ulen, cfg.pass, plen);
        if (send_all(fd, auth, 3 + ulen + plen, deadline) < 0) return -1;
        unsigned char reply[2];
        if (recv_all(fd, reply, 2, deadline) < 0) return -1;
        if (reply[0] != 0x01 || reply[1] != 0x00) { errno = EACCES; return -1; }
    } else if (choice[1] != 0x00) {
        errno = EACCES;
        return -1;
    }

    unsigned char req[4 + 16 + 2];
    size_t reqlen = 0;
    req[0] = 0x05; req[1] = 0x01; req[2] = 0x00;
    unsigned short port;
    if (addr->sa_family == AF_INET) {
        const struct sockaddr_in *in = (const struct sockaddr_in *)addr;
        req[3] = 0x01;
        memcpy(req + 4, &in->sin_addr, 4);
        port = in->sin_port;
        reqlen = 4 + 4;
    } else if (addr->sa_family == AF_INET6) {
        const struct sockaddr_in6 *in6 = (const struct sockaddr_in6 *)addr;
        req[3] = 0x04;
        memcpy(req + 4, &in6->sin6_addr, 16);
        port = in6->sin6_port;
        reqlen = 4 + 16;
    } else {
        errno = EAFNOSUPPORT;
        return -1;
    }
    memcpy(req + reqlen, &port, 2);
    reqlen += 2;
    if (send_all(fd, req, reqlen, deadline) < 0) return -1;

    unsigned char head[4];
    if (recv_all(fd, head, 4, deadline) < 0) return -1;
    if (head[0] != 0x05 || head[2] != 0x00) { errno = EPROTO; return -1; }
    if (head[1] != 0x00) {
        errno = (head[1] == 0x02 || head[1] == 0x03) ? EACCES : ECONNREFUSED;
        return -1;
    }
    size_t skip = 0;
    if (head[3] == 0x01) skip = 4 + 2;
    else if (head[3] == 0x04) skip = 16 + 2;
    else if (head[3] == 0x03) {
        unsigned char len;
        if (recv_all(fd, &len, 1, deadline) < 0) return -1;
        skip = (size_t)len + 2;
    } else { errno = EPROTO; return -1; }
    unsigned char drain[300];
    if (skip > sizeof(drain)) { errno = EPROTO; return -1; }
    return recv_all(fd, drain, skip, deadline);
}

static void base64_encode(const unsigned char *in, size_t len, char *out) {
    static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t i = 0, o = 0;
    while (i < len) {
        uint32_t v = (uint32_t)in[i++] << 16;
        int have = 1;
        if (i < len) { v |= (uint32_t)in[i++] << 8; have++; }
        if (i < len) { v |= (uint32_t)in[i++]; have++; }
        out[o++] = tbl[(v >> 18) & 0x3f];
        out[o++] = tbl[(v >> 12) & 0x3f];
        out[o++] = have >= 2 ? tbl[(v >> 6) & 0x3f] : '=';
        out[o++] = have >= 3 ? tbl[v & 0x3f] : '=';
    }
    out[o] = '\0';
}

static int http_handshake(int fd, const struct sockaddr *addr, long long deadline) {
    char dest[INET6_ADDRSTRLEN + 16];
    unsigned short port;
    if (addr->sa_family == AF_INET) {
        const struct sockaddr_in *in = (const struct sockaddr_in *)addr;
        char ip[INET_ADDRSTRLEN];
        if (!inet_ntop(AF_INET, &in->sin_addr, ip, sizeof(ip))) { errno = EAFNOSUPPORT; return -1; }
        port = ntohs(in->sin_port);
        snprintf(dest, sizeof(dest), "%s:%u", ip, (unsigned)port);
    } else if (addr->sa_family == AF_INET6) {
        const struct sockaddr_in6 *in6 = (const struct sockaddr_in6 *)addr;
        char ip[INET6_ADDRSTRLEN];
        if (!inet_ntop(AF_INET6, &in6->sin6_addr, ip, sizeof(ip))) { errno = EAFNOSUPPORT; return -1; }
        port = ntohs(in6->sin6_port);
        snprintf(dest, sizeof(dest), "[%s]:%u", ip, (unsigned)port);
    } else {
        errno = EAFNOSUPPORT;
        return -1;
    }
    char req[2048];
    int header_len;
    if (cfg.user[0] || cfg.pass[0]) {
        char cred[520];
        snprintf(cred, sizeof(cred), "%s:%s", cfg.user, cfg.pass);
        char b64[720];
        base64_encode((const unsigned char *)cred, strlen(cred), b64);
        header_len = snprintf(req, sizeof(req),
            "CONNECT %s HTTP/1.1\r\nHost: %s\r\nProxy-Connection: Keep-Alive\r\nProxy-Authorization: Basic %s\r\n\r\n",
            dest, dest, b64);
    } else {
        header_len = snprintf(req, sizeof(req),
            "CONNECT %s HTTP/1.1\r\nHost: %s\r\nProxy-Connection: Keep-Alive\r\n\r\n", dest, dest);
    }
    if (header_len <= 0 || (size_t)header_len >= sizeof(req)) { errno = E2BIG; return -1; }
    if (send_all(fd, req, (size_t)header_len, deadline) < 0) return -1;

    char resp[8192];
    size_t used = 0;
    for (;;) {
        if (used >= sizeof(resp) - 1) { errno = EPROTO; return -1; }
        ssize_t n = recv(fd, resp + used, sizeof(resp) - 1 - used, 0);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            if (wait_fd(fd, POLLIN, deadline) < 0) return -1;
            continue;
        }
        if (n <= 0) { if (n == 0) errno = ECONNRESET; return -1; }
        used += (size_t)n;
        resp[used] = '\0';
        char *end = strstr(resp, "\r\n\r\n");
        if (end) {
            if (strncmp(resp, "HTTP/", 5) != 0) { errno = EPROTO; return -1; }
            char *sp = strchr(resp, ' ');
            int code = sp ? atoi(sp + 1) : 0;
            if (code < 200 || code > 299) { errno = code == 407 ? EACCES : ECONNREFUSED; return -1; }
            return 0;
        }
    }
}

int connect(int fd, const struct sockaddr *addr, socklen_t addrlen) {
    if (!real_connect) {
        if (!real_connect) real_connect = dlsym(RTLD_NEXT, "connect");
        if (!real_connect) { errno = ENOSYS; return -1; }
    }
    if (!cfg.enabled || !addr) return real_connect(fd, addr, addrlen);
    if (addr->sa_family != AF_INET && addr->sa_family != AF_INET6) return real_connect(fd, addr, addrlen);
    if (is_loopback(addr)) return real_connect(fd, addr, addrlen);

    int socktype = 0; socklen_t stlen = sizeof(socktype);
    if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &socktype, &stlen) == 0 && socktype != SOCK_STREAM)
        return real_connect(fd, addr, addrlen);

    int oldflags = fcntl(fd, F_GETFL, 0);
    if (oldflags >= 0) fcntl(fd, F_SETFL, oldflags | O_NONBLOCK);
    long long deadline = now_ms() + PROXY_TIMEOUT_MS;

    int proxyfd = connect_proxy_socket(addr->sa_family, deadline);
    if (proxyfd == -2) {
        if (oldflags >= 0) fcntl(fd, F_SETFL, oldflags);
        return real_connect(fd, addr, addrlen);
    }
    if (proxyfd < 0) {
        if (oldflags >= 0) fcntl(fd, F_SETFL, oldflags);
        return -1;
    }

    int rc = cfg.http ? http_handshake(proxyfd, addr, deadline) : socks5_handshake(proxyfd, addr, deadline);
    int saved = errno;
    if (rc == 0) {
        if (proxyfd != fd) {
            if (dup2(proxyfd, fd) < 0) { saved = errno; rc = -1; }
        }
        if (rc == 0 && oldflags >= 0) fcntl(fd, F_SETFL, oldflags);
        if (proxyfd != fd) close(proxyfd);
        if (rc == 0) return 0;
    } else {
        if (proxyfd != fd) close(proxyfd);
        else if (oldflags >= 0) fcntl(fd, F_SETFL, oldflags);
    }
    errno = saved;
    return -1;
}
