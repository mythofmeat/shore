
%global debug_package %{nil}
%global _build_id_links none
%global __strip /bin/true
%global __provides_exclude_from ^%{_libdir}/shore-desktop/.*$
%global __requires_exclude ^lib(EGL|GLESv2|ffmpeg|vk_swiftshader|vulkan)\\.so.*$

Name:           shore
Version:        4.80.3
Release:        1%{?dist}
Summary:        Persistent AI character engine
License:        MIT OR Apache-2.0
URL:            https://github.com/mythofmeat/shore
Source0:        %{name}-%{version}.tar.gz

BuildRequires:  unzip
BuildRequires:  systemd-rpm-macros
Requires:       git
Requires:       /usr/bin/setpriv
Recommends:     cargo
Recommends:     curl
Recommends:     ffmpeg-free
Recommends:     file
Recommends:     git-lfs
Recommends:     jq
Recommends:     openssh-clients
Recommends:     procps-ng
Recommends:     python3
Recommends:     python3-pip
Recommends:     ripgrep
Obsoletes:      shore-cli < %{version}-%{release}
Provides:       shore-cli = %{version}-%{release}

%description
The shore command, which is both the CLI and the daemon. The daemon runs as
the shore-daemon systemd service under its own shore user, once you enable it.

%package -n shore-desktop
Summary:        Persistent AI character engine — desktop app for the daemon's browser client
License:        (MIT OR Apache-2.0) AND OFL-1.1 AND MIT AND BSD-3-Clause
Requires:       libnotify
Requires:       xdg-utils

%description -n shore-desktop
A desktop window for the shore daemon's browser client, with its own Electron.

%prep
%autosetup

%build
cd daemon
bun install --frozen-lockfile
bun run build:shore
cd ../desktop
bun install --frozen-lockfile
bun run app:linux

%install
install -Dm755 daemon/dist/shore %{buildroot}%{_bindir}/shore
install -Dm644 contrib/systemd/shore-daemon.service %{buildroot}%{_unitdir}/shore-daemon.service
install -Dm644 contrib/systemd/shore.sysusers %{buildroot}%{_sysusersdir}/shore.conf
install -Dm644 contrib/systemd/shore.tmpfiles %{buildroot}%{_tmpfilesdir}/shore.conf
install -dm755 %{buildroot}%{_datadir}/fish/vendor_completions.d
install -dm755 %{buildroot}%{_datadir}/bash-completion/completions
install -dm755 %{buildroot}%{_datadir}/zsh/site-functions
daemon/dist/shore completions fish >%{buildroot}%{_datadir}/fish/vendor_completions.d/shore.fish
daemon/dist/shore completions bash >%{buildroot}%{_datadir}/bash-completion/completions/shore
daemon/dist/shore completions zsh >%{buildroot}%{_datadir}/zsh/site-functions/_shore

install -dm755 %{buildroot}%{_libdir}
cp -r --no-preserve=ownership out/desktop/shore-desktop-linux-* %{buildroot}%{_libdir}/shore-desktop
chmod 4755 %{buildroot}%{_libdir}/shore-desktop/chrome-sandbox
install -dm755 %{buildroot}%{_bindir}
ln -s ../%{_lib}/shore-desktop/shore-desktop %{buildroot}%{_bindir}/shore-desktop
install -Dm644 desktop/shore-desktop.desktop %{buildroot}%{_datadir}/applications/shore-desktop.desktop
install -Dm644 desktop/assets/shore.svg %{buildroot}%{_datadir}/icons/hicolor/scalable/apps/shore-desktop.svg
install -Dm644 desktop/assets/shore.png %{buildroot}%{_datadir}/icons/hicolor/512x512/apps/shore-desktop.png

%post
%systemd_post shore-daemon.service

%preun
%systemd_preun shore-daemon.service

%postun
%systemd_postun_with_restart shore-daemon.service

%files
%license LICENSE-MIT LICENSE-APACHE-2.0 daemon/src/tools/patch/NOTICE
%{_bindir}/shore
%{_unitdir}/shore-daemon.service
%{_sysusersdir}/shore.conf
%{_tmpfilesdir}/shore.conf
%{_datadir}/fish/vendor_completions.d/shore.fish
%{_datadir}/bash-completion/completions/shore
%{_datadir}/zsh/site-functions/_shore

%files -n shore-desktop
%license LICENSE-MIT LICENSE-APACHE-2.0
%license desktop/dist/shell/fonts/LICENSE-Geist.txt desktop/dist/shell/fonts/LICENSE-GeistMono.txt
%{_bindir}/shore-desktop
%{_libdir}/shore-desktop/
%{_datadir}/applications/shore-desktop.desktop
%{_datadir}/icons/hicolor/scalable/apps/shore-desktop.svg
%{_datadir}/icons/hicolor/512x512/apps/shore-desktop.png
