# Disposable storage fixture

Exposes only an HTTP health response on port 8080. No user account, file HTTP endpoint or outbound application requests. The process runs as UID 1000 from a digest-pinned official Node image. No persistent app volume or default Homepage tile is declared.

File access comes only from native MOS storage folders or explicitly approved shared-storage capabilities. These packages require the unreleased MOS 0.25.0 storage PoC and remain unverified external packages. Bulk files are outside app-configuration backups.
