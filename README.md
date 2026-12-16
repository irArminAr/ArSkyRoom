# Ar SkyRoom

A Persian, self-hosted online meeting and classroom platform. This MVP includes username/password authentication, user-managed meeting rooms, custom meeting URLs, and LiveKit media rooms.

## Account rules

- Registration requires only `username`, `password`, and `confirmPassword`.
- Login requires only `username` and `password`.
- Usernames are 3–24 characters and support Unicode letters/numbers plus `.`, `_`, and `-`.
- Passwords must contain at least 8 characters and are hashed with bcrypt (cost 12).
- Accounts do not expire and are never removed because of inactivity.
- Browser session JWTs last 7 days. An expired session requires another login; it does not delete the account.
- The first account on a fresh installation becomes the admin; later accounts are members.

## Meeting rules

- Each user can own up to **4 active meetings** at once.
- During creation, the owner chooses a meeting title and a custom URL address.
- The URL on a root-domain deployment is `https://your-site.example/meeting-name`; locally it is `http://localhost:5173/meeting-name`. On the repository's GitHub Pages path it includes the project base, for example `https://username.github.io/ArSkyRoom/meeting-name`.
- Addresses are 3–50 Unicode letters/numbers separated by hyphens; Persian and Latin are supported.
- Addresses are unique across active meetings. Once a meeting is removed, its address can be reused.
- A meeting unused for **72 hours (3 days)** is automatically deleted from the application store and LiveKit.
- Issuing a meeting access token records activity. A meeting with connected participants is considered active and is not deleted.
- Cleanup runs at startup, before room listing/creation, and every 15 minutes. Scheduled deletion can occur up to about 15 minutes after the 72-hour threshold.

## Local development on Windows 10/11

Requirements: Node.js 20+, npm, and Docker Desktop with WSL 2 enabled.

1. Extract the source archive.
2. Open PowerShell in the `ArSkyRoom` directory.
3. Run:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\start-local.ps1
   ```

4. Open `http://localhost:5173` after the services start.
5. On a fresh installation, the first registered username becomes the administrator.

Stop LiveKit with:

```powershell
.\stop-livekit.ps1
```

## Authentication API

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/auth/register` | Create account using `username`, `password`, `confirmPassword` |
| `POST` | `/api/auth/login` | Sign in using `username`, `password` |
| `GET` | `/api/me` | Return the current authenticated account |

## Technology

- Frontend: React, TypeScript, Vite, React Router
- API: Node.js, Express, JWT, bcrypt
- Media server: LiveKit
- Local infrastructure: Docker Compose

## GitHub and hosting

Repository name: `ArSkyRoom`. GitHub Pages can publish only the static frontend. The API and LiveKit media server must run on your PC or a separate server. Public use requires a domain, HTTPS/WSS, a public IP, and media networking configuration.

## Before public deployment

- Replace first-registrant administrator assignment with a secure initial-admin bootstrap process.
- Move the JSON data store to PostgreSQL.
- Set strong, unique JWT and LiveKit secrets.
- Add revocable meeting invitations and optional host approval for private meetings.
- Configure HTTPS, backups, audit logs, monitoring, and abuse protection.
- Since accounts do not use email, design a secure alternative password recovery process (for example one-time recovery codes or administrator-assisted recovery).

This is an extensible MVP, not yet a full commercial Skyroom replacement. Cloud recording, collaborative whiteboard, document presentation/annotation, attendance reporting, and production-scale infrastructure remain future work.
