<div align="center">
  <img src="logo.png" alt="Streamflow logo" width="120" height="120">
  <h1>Streamflow API</h1>
  <p>The backend of a music platform: listeners play and search, artists upload, and staff review every song before it goes live.</p>

  [![Tests](https://github.com/Stream-Flow-App/Backend/actions/workflows/tests.yml/badge.svg)](https://github.com/Stream-Flow-App/Backend/actions/workflows/tests.yml)

  [Live app](https://streamflow-online.vercel.app) · [Frontend](https://github.com/Stream-Flow-App/Frontend) · [API reference](_docs/FULL_API_REFERENCE.md) · [Case study](https://zackriver.com/projects/streamflow)
</div>

## What it does

- **Four roles:** listener, artist, moderator and admin. A role change works at once, even for someone already signed in.
- **Streaming in parts:** the player asks for the part it needs, so jumping ahead never downloads the whole song.
- **Review before release:** uploads wait for staff approval, and an artist's edit sends the song back to review.
- **Accountable staff:** every ban, role change, review and deletion is recorded with who did it and why, and there is always an admin left.
- **Private means private:** a hidden song gives the same answer as one that does not exist, and never shows up in lists, search or other people's playlists.
- **Safer accounts:** single-use reset links, limits on login attempts, and a password change that signs out every other device.
- **Playlists, albums, favourites, notifications** and artist applications.

## Built with

Node.js, Express 5, PostgreSQL, MongoDB, JWT, Cloudinary for songs and images, and Brevo or Gmail for email.

**Why two databases?** Accounts, songs, albums, playlists, favourites and applications all point to each other, so they live in PostgreSQL. Deleting a song also takes it out of every playlist, a song cannot be in a list twice, and approving an artist changes the application, the role and the notification together or not at all. MongoDB keeps one thing: where each person's player stopped, a small document that is replaced every few seconds. If MongoDB is down, the app still works.

## Run it with Docker

You need only Docker, with Compose 2.34 or newer. This starts everything, with nothing to fill in:

```bash
docker compose -f oci://docker.io/zackriver/streamflow up -d --wait -y
```

Open `http://localhost:5295`. There are nine demo songs by three invented artists, written note by note by [`docker/demo/make.js`](docker/demo/make.js). Emails arrive at `http://localhost:8127`, and songs and pictures stay on your disk.

The first start makes an admin with its own password. This shows it:

```bash
docker compose -p streamflow-app exec api cat /keys/admin
```

Sign in as `admin@streamflow.local`, or as the demo artist `lunavale@streamflow.local` with the same password.

| To | Run |
| --- | --- |
| Stop it and keep the data | `docker compose -p streamflow-app down` |
| Stop it and delete the data | `docker compose -p streamflow-app down --volumes` |
| Build the images yourself | `FRONTEND=../Frontend scripts/images.sh`, then `docker compose -f compose.run.yaml up -d --wait` |

It is made for one computer: every address is open to this computer only.

## Run it without Docker

You need Node.js 22 and a PostgreSQL database, such as Supabase. The tables are made on the first start. MongoDB is optional. Without a Cloudinary account, uploads stay in the `uploads` folder. Password reset emails need Brevo, Gmail or another mail server.

```bash
npm install
cp .env.example .env   # then fill it in
npm run dev
```

The API opens on `http://localhost:3000`, with the reference on `/` and Swagger on `/api-docs`.

## Test it

```bash
npm test
```

221 tests start the real API against a temporary PostgreSQL and MongoDB. They check sign-in, roles, who can hear a song, how playlists and albums are saved, and what the database promises. They need no `.env` file and never touch live data. The first run downloads a MongoDB test program. GitHub Actions runs them on every push to `main` and on every pull request.

## Move from the old MongoDB version

Set `DATABASE_URL` and `COPY_FROM_MONGO=true`, keep `MONGO_URI`, and start the server once. It copies everything into the empty PostgreSQL tables, together or not at all, and logs how many rows it copied. It never deletes the old data. `npm run copy-data` does the same without starting the server.

## Where things are

| Folder | What is in it |
| --- | --- |
| `routes` | Addresses, and who may use them |
| `middlewares` | Sign-in, roles, checks and image resizing |
| `controllers` | What each address does |
| `models` | The queries, one file for each kind of data |
| `db/migrations` | The tables, as SQL files that run once, in order |
| `utils/access.js` | The one rule for who can hear a song |
| `docker` | The start of a fresh copy: its secrets, admin and demo music |
| `test` | The tests |
| `_docs` | API reference and technical notes |

## Background

This began as Ghanily, a backend I built during my NTI training, and grew into a full-stack app. A teammate also worked on the frontend.
