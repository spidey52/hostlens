#!/bin/sh
# hostlens-root: everything the Hostlens agent may do as root, and nothing else. sudo lets the agent's user run
# this one file (see /etc/sudoers.d/hostlens). `hostlens root setup` installs it root-owned, so the agent's user
# cannot change it. Every argument is checked here, not in the agent.
#
#   ping                               version, then the systemd units the agent may control
#   nginx-test                         nginx -t
#   nginx-reload                       nginx -t, then reload
#   nginx-archive <dir> <file>         move /etc/nginx/<dir>/<file> to /var/backups/hostlens-nginx/<stamp>/<dir>/;
#                                      nginx -t without it, then reload; if the test fails it is put back
#   nginx-restore <stamp> <dir> <file> move it back, nginx -t, reload (back to the archive if the test fails)
#   nginx-logformat on|off             add or remove /etc/nginx/conf.d/hostlens-log.conf (a JSON access log with
#                                      the domain and the time per request); nginx -t, reload, undone if it fails
#   systemd restart|stop|start|reload <unit>   only for units listed in /etc/hostlens/units
set -eu
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 022
VERSION=1
NGINX_DIR=/etc/nginx
ARCHIVE=/var/backups/hostlens-nginx
UNITS=/etc/hostlens/units
LOGCONF=$NGINX_DIR/conf.d/hostlens-log.conf

die() { echo "hostlens-root: $*" >&2; exit 2; }
name_ok() { case "$1" in '' | . | .. | -* | */* | *[!A-Za-z0-9._@-]*) die "not an allowed name: $1" ;; esac; }
dir_ok() { case "$1" in sites-enabled | sites-available | conf.d) ;; *) die "not an nginx site folder: $1" ;; esac; }
stamp_ok() { case "$1" in [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]) ;; *) die "not an archive stamp: $1" ;; esac; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }
reload() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nginx; then systemctl reload nginx; else nginx -s reload; fi
}
# nginx -t; on failure run the undo command given (it may use only the globals below, never $1 $2 ...) and stop
test_or_undo() {
  if out=$(nginx -t 2>&1); then return 0; fi
  eval "$1"
  echo "$out" >&2
  echo "nginx -t failed: undone, nginx not reloaded" >&2
  exit 1
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
ping)
  echo "hostlens-root $VERSION"
  if [ -r "$UNITS" ]; then grep -E '^[A-Za-z0-9._@-]+$' "$UNITS" || true; fi
  ;;
nginx-test)
  nginx -t 2>&1
  ;;
nginx-reload)
  test_or_undo ":"
  reload
  ;;
nginx-archive)
  [ $# -eq 2 ] || die "usage: nginx-archive <dir> <file>"
  dir_ok "$1"
  name_ok "$2"
  src=$NGINX_DIR/$1/$2
  exists "$src" || die "no file $src"
  [ -d "$src" ] && [ ! -L "$src" ] && die "$src is a folder"
  stamp=$(date +%Y%m%d-%H%M%S)
  dest=$ARCHIVE/$stamp/$1
  moved=$dest/$2
  exists "$moved" && die "$moved exists already: try again in a second"
  mkdir -p "$dest"
  chmod 755 "$ARCHIVE" "$ARCHIVE/$stamp" "$dest"
  mv "$src" "$moved"
  test_or_undo 'mv "$moved" "$src"; rmdir "$dest" "$ARCHIVE/$stamp" 2>/dev/null || true'
  reload
  echo "$stamp"
  ;;
nginx-restore)
  [ $# -eq 3 ] || die "usage: nginx-restore <stamp> <dir> <file>"
  stamp_ok "$1"
  dir_ok "$2"
  name_ok "$3"
  src=$ARCHIVE/$1/$2/$3
  dst=$NGINX_DIR/$2/$3
  exists "$src" || die "not in the archive: $src"
  exists "$dst" && die "$dst exists already"
  mv "$src" "$dst"
  test_or_undo 'mv "$dst" "$src"'
  reload
  rmdir "$ARCHIVE/$1/$2" "$ARCHIVE/$1" 2>/dev/null || true
  ;;
nginx-logformat)
  [ $# -eq 1 ] || die "usage: nginx-logformat on|off"
  [ -d "$NGINX_DIR/conf.d" ] || die "no $NGINX_DIR/conf.d"
  case "$1" in
  on)
    exists "$LOGCONF" && { echo "already on"; exit 0; }
    cat >"$LOGCONF" <<'CONF'
# Added by Hostlens (hostlens-root nginx-logformat on); remove with: hostlens-root nginx-logformat off
# One JSON line per request with the domain and the time it took, next to the logs nginx already writes.
log_format hostlens escape=json '{"t":"$time_iso8601","host":"$host","m":"$request_method","uri":"$request_uri","s":$status,"b":$body_bytes_sent,"rt":$request_time,"urt":"$upstream_response_time","ip":"$remote_addr","ua":"$http_user_agent"}';
access_log /var/log/nginx/hostlens.log hostlens;
CONF
    chmod 644 "$LOGCONF"
    test_or_undo 'rm -f "$LOGCONF"'
    reload
    ;;
  off)
    exists "$LOGCONF" || { echo "already off"; exit 0; }
    keep=$(mktemp)
    mv "$LOGCONF" "$keep"
    test_or_undo 'mv "$keep" "$LOGCONF"'
    rm -f "$keep"
    reload
    ;;
  *) die "usage: nginx-logformat on|off" ;;
  esac
  ;;
systemd)
  [ $# -eq 2 ] || die "usage: systemd restart|stop|start|reload <unit>"
  case "$1" in restart | stop | start | reload) ;; *) die "not an allowed systemd action: $1" ;; esac
  name_ok "$2"
  [ -r "$UNITS" ] && { grep -qxF "$2" "$UNITS" || grep -qxF "$2.service" "$UNITS"; } || die "$2 is not in $UNITS (hostlens root setup --units ...)"
  systemctl "$1" -- "$2"
  ;;
*)
  die "unknown command: ${cmd:-none} (ping, nginx-test, nginx-reload, nginx-archive, nginx-restore, nginx-logformat, systemd)"
  ;;
esac
