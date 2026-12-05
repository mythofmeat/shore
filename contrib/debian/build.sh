#!/bin/sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
out=$(mkdir -p "${1:-$root/out/debian}" && cd "${1:-$root/out/debian}" && pwd)
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$root/daemon/package.json")
arch=$(dpkg --print-architecture)

systemd="$root/contrib/systemd"

cd "$root/daemon"
bun install --frozen-lockfile
bun run build:shore

stage=$(mktemp -d)
pkg="$stage/debian/shore"
doc="$pkg/usr/share/doc/shore"
install -Dm755 dist/shore "$pkg/usr/bin/shore"
install -Dm644 "$systemd/shore-daemon.service" "$pkg/usr/lib/systemd/system/shore-daemon.service"
install -Dm644 "$systemd/shore.tmpfiles" "$pkg/usr/lib/tmpfiles.d/shore.conf"
install -d "$pkg/usr/share/bash-completion/completions" "$pkg/usr/share/zsh/vendor-completions" "$pkg/usr/share/fish/vendor_completions.d"
dist/shore completions bash >"$pkg/usr/share/bash-completion/completions/shore"
dist/shore completions zsh >"$pkg/usr/share/zsh/vendor-completions/_shore"
dist/shore completions fish >"$pkg/usr/share/fish/vendor_completions.d/shore.fish"
install -Dm644 -t "$doc" "$root/LICENSE-MIT" "$root/LICENSE-APACHE-2.0"
install -Dm644 src/tools/patch/LICENSE "$doc/codex-apply-patch.LICENSE"
install -Dm644 src/tools/patch/NOTICE "$doc/codex-apply-patch.NOTICE"
install -Dm755 -t "$pkg/DEBIAN" "$here/postinst" "$here/prerm" "$here/postrm"

printf 'Source: shore\n\nPackage: shore\nArchitecture: any\n' >"$stage/debian/control"
depends=$(cd "$stage" && dpkg-shlibdeps -O -e debian/shore/usr/bin/shore |
	sed -n 's/^shlibs:Depends=//p')
size=$(du -sk --exclude=DEBIAN "$pkg" | cut -f1)
sed -e "s/@VERSION@/$version/" -e "s/@ARCH@/$arch/" -e "s/@DEPENDS@/$depends/" -e "s/@SIZE@/$size/" \
	"$here/control" >"$pkg/DEBIAN/control"

dpkg-deb --root-owner-group --build "$pkg" "$out/shore_${version}_${arch}.deb"
