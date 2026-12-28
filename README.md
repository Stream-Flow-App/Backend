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
- **Private means private:** a hidden song gives the same answer as one that does not exist, and never shows up in lists, search or other people's playlists.
- **Safer accounts:** single-use reset links, limits on login attempts, and a password change that signs out every other device.
- **Playlists, albums, favourites, notifications** and artist applications.

## Built with

Node.js, Express 5, MongoDB with Mongoose, JWT, Cloudinary for songs and images, and Nodemailer.

## Run it

You need Node.js 22 and a MongoDB database. Uploads need a Cloudinary account, and password reset emails need a Gmail account.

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

85 tests start the real API against a temporary MongoDB and check sign-in, roles and who can hear a song. They need no `.env` file and never touch live data. The first run downloads a MongoDB test binary. GitHub Actions runs them on every push to `main` and on every pull request.

## Where things are

| Folder | What is in it |
| --- | --- |
| `routes` | Addresses, and who may use them |
| `middlewares` | Sign-in, roles, checks and image resizing |
| `controllers` | What each address does |
| `models` | Data models |
| `utils/access.js` | The one rule for who can hear a song |
| `test` | The tests |
| `_docs` | API reference and technical notes |

## Background

This began as Ghanily, a backend I built during my NTI training, and grew into a full-stack app. A teammate also worked on the frontend.
