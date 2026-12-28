  const path = require('path');
  const fs = require('fs');
  const Song = require('../models/song.Model');
  const { uploadToCloudinary } = require('../utils/cloudinary');
  const { canHear } = require('../utils/access');
  const { pageOf, remember } = require('../utils/query');

  // === Upload Audio ===
  exports.uploadAudio = async (req, res, next) => {
    try {
      const { title, genre, isPrivate, singer, duration } = req.body;

      // Validate files exist
      if (!req.files?.audio?.length || !req.files?.cover?.length) {
        return res.status(400).json({ message: 'Audio and cover image are required.' });
      }

      if (!title || !genre) {
        return res.status(400).json({ message: 'Title and genre are required.' });
      }

      // ✅ Correct singer parsing
      //rewrite it to turn the array into string has names and splitted by ','
      let singers = '';
      if (Array.isArray(singer)) {
        singers = singer.join(',');
      } else if (typeof singer === 'string') {
        singers = singer;
      }

      if (!singers || singers.length === 0) {
        return res.status(400).json({ message: 'At least one singer is required.' });
      }

      if (!duration || isNaN(duration) || duration <= 0) {
        return res.status(400).json({ message: 'Valid duration is required.' });
      }

      const audioFile = req.files.audio[0];
      const coverFile = req.files.cover[0];

      let cloudAudioUrl = `/uploads/audio/${audioFile.filename}`;
      let cloudCoverUrl = `/uploads/audio/${coverFile.filename}`;

      try {
        cloudAudioUrl = await uploadToCloudinary(audioFile.path, 'streamflow/audio', 'video');
        cloudCoverUrl = await uploadToCloudinary(coverFile.path, 'streamflow/covers', 'image');
      } catch (uploadError) {
        console.error("Cloudinary upload failed during audio creation:", uploadError);
      }

      const audio = await Song.create({
        title: title.trim(),
        genre: genre.trim(),
        isPrivate: isPrivate === 'true',
        singer: singers,
        audioUrl: cloudAudioUrl,
        coverImageUrl: cloudCoverUrl,
        uploadedBy: req.user._id,
        duration: Number(duration),
        status: (req.user.role === 'admin' || req.user.role === 'moderator') ? 'approved' : 'pending'
      });

      res.status(201).json({ message: 'Audio uploaded successfully.', audio });
    } catch (err) {
      next(err);
    }
  };

  // === Get Public Audios ===
  exports.getPublicAudios = async (req, res, next) => {
    try {
      const { page, limit, skip } = pageOf(req.query, 50);

      const { songs: audios, total: totalCount } = await Song.public(req.query, { limit, skip });

      res.json({ 
        count: audios.length, 
        totalCount,
        totalPages: Math.ceil(totalCount / limit),
        currentPage: page,
        audios 
      });
    } catch (err) {
      next(err);
    }
  };

  // === Get My Audios ===
  exports.getMyAudios = async (req, res, next) => {
    try {
      const { page, limit, skip } = pageOf(req.query, 20);

      const { songs: audios, total: totalCount } = await Song.byOwner(req.user._id, { limit, skip });

      res.json({ 
        count: audios.length, 
        totalCount,
        totalPages: Math.ceil(totalCount / limit),
        currentPage: page,
        audios 
      });
    } catch (err) {
      next(err);
    }
  };

  // === Search Audios & Playlists (Unified) ===
  exports.searchAudios = async (req, res, next) => {
    try {
      const query = req.query.q;
      const { page, limit, skip } = pageOf(req.query, 50);
      
      if (typeof query !== 'string' || !query.trim()) {
        return res.status(200).json({ audios: [], playlists: [] });
      }

      const Playlist = require('../models/playlist.Model');
      const User = require('../models/user.Model');
      const Album = require('../models/album.Model');
      const { genre, category, artist } = req.query;

      const [songs, lists, people, records] = await remember(JSON.stringify([query, genre, category, artist, page, limit]), () => Promise.all([
        Song.public({ text: query, genre, category, artist }, { limit, skip }),
        Playlist.search(query, { limit, skip }),
        User.searchArtists(query, limit, skip),
        Album.search(query, { limit, skip }),
      ]));
      const { songs: audios, total: totalAudios } = songs;
      const { items: playlists, total: totalPlaylists } = lists;
      const { items: users, total: totalUsers } = people;
      const { items: albums, total: totalAlbums } = records;

      res.status(200).json({
        audios,
        totalAudios,
        playlists,
        totalPlaylists,
        users,
        totalUsers,
        albums,
        totalAlbums,
        currentPage: page,
        totalPages: Math.max(Math.ceil(totalAudios / limit), Math.ceil(totalPlaylists / limit), Math.ceil(totalUsers / limit))
      });
    } catch (error) {
      console.error('Error in searchAudios:', error);
      res.status(500).json({ message: 'Search failed.', error: error.message });
    }
  };

  // === Stream Audio ===
  exports.streamAudio = async (req, res, next) => {
    try {
      const audio = await Song.byId(req.params.id);
      // A hidden song answers like a missing one, so nobody can test which ids exist
      if (!canHear(audio, req.user)) return res.status(404).json({ message: 'Audio not found.' });

      let relativePath = audio.audioUrl;

      // If the audioUrl is already a Cloudinary/external URL, just redirect the player there!
      if (relativePath.startsWith('http://') || relativePath.startsWith('https://')) {
        return res.redirect(relativePath);
      }

      // Backwards compatibility for old records that stored absolute paths
      if (relativePath.includes('/uploads/audio/')) {
        relativePath = '/uploads/audio/' + relativePath.split('/uploads/audio/')[1];
      }

      const filePath = path.join(__dirname, '..', relativePath);

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ message: 'Audio file missing on server.' });
      }

      const stat = fs.statSync(filePath);
      // "bytes=100-199", "bytes=100-" or "bytes=-100" for the last 100. Anything else gets the whole song.
      const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '') || [];
      const last = stat.size - 1;
      const start = from ? Number(from) : Math.max(0, stat.size - Number(to));
      const end = from && to ? Math.min(Number(to), last) : last;

      if ((from || to) && !(from && to && Number(to) < Number(from))) {
        if (start > last) {
          return res.status(416).set('Content-Range', `bytes */${stat.size}`).end();
        }

        const chunkSize = (end - start) + 1;

        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunkSize,
          'Content-Type': 'audio/mpeg',
        });

        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Length': stat.size,
          'Content-Type': 'audio/mpeg',
        });
        fs.createReadStream(filePath).pipe(res);
      }
    } catch (err) {
      next(err);
    }
  };

  // === Update Audio ===
  exports.updateAudio = async (req, res, next) => {
    try {
      const current = await Song.byId(req.params.id);
      if (!current) return res.status(404).json({ message: 'Audio not found.' });
      if (current.uploadedBy !== req.user._id && !['admin', 'moderator'].includes(req.user.role)) {
        return res.status(403).json({ message: 'Forbidden. Not your audio.' });
      }

      const { title, genre, isPrivate, singer } = req.body;
      const changes = {
        title: title?.trim() || undefined,
        genre: genre?.trim() || undefined,
        isPrivate: isPrivate === undefined ? undefined : isPrivate === 'true' || isPrivate === true,
        singer: (Array.isArray(singer) ? singer.join(',') : singer) || undefined,
      };

      if (req.files?.cover?.length) {
        try {
          changes.coverImageUrl = await uploadToCloudinary(req.files.cover[0].path, 'streamflow/covers', 'image');
        } catch (uploadError) {
          console.error("Cloudinary upload failed during audio update:", uploadError);
        }
      }

      // If the artist updates the song data, it goes back to pending for moderation
      if (current.uploadedBy === req.user._id) changes.status = 'pending';

      const audio = await Song.update(current._id, changes);
      res.json({ message: 'Audio updated.', audio });
    } catch (err) {
      next(err);
    }
  };

  // === Delete Audio ===
  exports.deleteAudio = async (req, res, next) => {
    try {
      const audio = await Song.byId(req.params.id);
      if (!audio) return res.status(404).json({ message: 'Audio not found.' });
      if (audio.uploadedBy !== req.user._id) {
        return res.status(403).json({ message: 'Forbidden. Not your audio.' });
      }

      await Song.remove(audio._id);
      res.json({ message: 'Audio deleted.' });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Delete Audio ===
  exports.adminDeleteAudio = async (req, res, next) => {
    try {
      if (!await Song.remove(req.params.id)) return res.status(404).json({ message: 'Audio not found.' });
      res.json({ message: 'Audio deleted by admin.' });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Get All Audios ===
  exports.getAdminAllAudios = async (req, res, next) => {
    try {
      // Admin should see ALL audios, regardless of status
      const audios = await Song.all();
      res.json({ count: audios.length, audios });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Get Pending Audios ===
  exports.getPendingAudios = async (req, res, next) => {
    try {
      const { page, limit, skip } = pageOf(req.query, 50);

      const { songs: audios, total: totalCount } = await Song.pending({ limit, skip });

      res.json({
        count: audios.length,
        totalCount,
        totalPages: Math.ceil(totalCount / limit),
        currentPage: page,
        audios
      });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Approve Audio ===
  exports.approveAudio = async (req, res, next) => {
    try {
      const audio = await Song.update(req.params.id, { status: 'approved' });
      if (!audio) return res.status(404).json({ message: 'Audio not found.' });
      res.json({ message: 'Audio approved successfully.', audio });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Reject Audio ===
  exports.rejectAudio = async (req, res, next) => {
    try {
      const audio = await Song.update(req.params.id, { status: 'rejected' });
      if (!audio) return res.status(404).json({ message: 'Audio not found.' });
      res.json({ message: 'Audio rejected successfully.', audio });
    } catch (err) {
      next(err);
    }
  };

  // === Increment Listen Times and Total Listen Seconds ===
  exports.incrementListenTimes = async (req, res, next) => {
    try {
      // Never more than a day at once
      const seconds = Math.min(86_400, Math.max(0, Number(req.body?.listenedSeconds) || 0));
      const audio = await Song.addListening(req.params.id, seconds, req.body?.isNewPlay !== false ? 1 : 0);

      if (!audio) {
        return res.status(404).json({ message: 'Audio not found' });
      }

      res.status(200).json({ 
        message: 'Listen time incremented', 
        listenTimes: audio.listenTimes,
        totalListenSeconds: audio.totalListenSeconds
      });
    } catch (err) {
      next(err);
    }
  };