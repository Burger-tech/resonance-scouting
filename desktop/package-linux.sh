#!/usr/bin/env bash
# Wrap the same portable launcher for graphical Debian and Arch package managers.
# Package installation never starts the app, modifies system services or runs scripts.
set -euo pipefail
binary=$(realpath "$1")
out=$(dirname "$binary")
here=$(dirname "$(realpath "$0")")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
version=$(tr -d '\r\n' < "$here/VERSION")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
cd "$tmp"
install -Dm755 "$binary" usr/bin/resonance-setup
install -Dm644 "$here/../assets/icon.svg" usr/share/icons/hicolor/scalable/apps/resonance-setup.svg
mkdir -p usr/share/applications
cat >usr/share/applications/resonance-setup.desktop <<'EOF'
[Desktop Entry]
Type=Application
Name=Resonance Setup
Comment=Connect this computer to Resonance Scouting for Parallax and AI insights
Exec=/usr/bin/resonance-setup
Icon=resonance-setup
Terminal=false
Categories=Utility;
EOF
cat >control <<EOF
Package: resonance-setup
Version: $version
Architecture: amd64
Maintainer: Resonance Scouting <noreply@chatfieldrobotics.org>
Depends: bash, curl, sudo, systemd, libx11-6, libxft2, libxext6, libxrender1, libxss1, libc6
Description: Graphical Parallax and AI insights setup for Resonance Scouting
EOF
printf '2.0\n' >debian-binary
tar --owner=0 --group=0 -czf control.tar.gz control
tar --owner=0 --group=0 -czf data.tar.gz usr
ar rc resonance.deb debian-binary control.tar.gz data.tar.gz
cp resonance.deb "$out/Resonance-Setup-Debian-amd64.deb"
cat >.PKGINFO <<EOF
pkgname = resonance-setup
pkgbase = resonance-setup
pkgver = $version-1
pkgdesc = Graphical Parallax and AI insights setup for Resonance Scouting
url = https://scout.chatfieldrobotics.org/
builddate = $(date +%s)
packager = Resonance Scouting
size = $(du -sb usr | cut -f1)
arch = x86_64
depend = bash
depend = curl
depend = sudo
depend = systemd
depend = libx11
depend = libxft
depend = libxext
depend = libxrender
depend = libxss
EOF
bsdtar --uid 0 --gid 0 --format=mtree --options='!all,use-set,type,uid,gid,mode,time,size,sha256' -cf - .PKGINFO usr | gzip -n > .MTREE
bsdtar --uid 0 --gid 0 --uname root --gname root -cf - .PKGINFO .MTREE usr | zstd -q -o "$out/Resonance-Setup-Arch-x86_64.pkg.tar.zst" -f
