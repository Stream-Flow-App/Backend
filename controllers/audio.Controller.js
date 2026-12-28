  const path = require('path');
  const fs = require('fs');
  const Audio = require('../models/audio.Model');
  const { uploadToCloudinary } = require('../utils/cloudinary');
  const { canHear, safePattern } = require('../utils/access');
  const { pageOf, remember } = require('../utils/query');

  // Only the fields the player and the lists use.
  const LIST = 'title singer genre category duration audioUrl coverImageUrl uploadedBy createdAt listenTimes status isPrivate';

  // === Upload Audio ===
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

      const audio = new Audio({
        title: title.trim(),
        genre: genre.trim(),
        isPrivate: isPrivate === 'true',
        singer: singers,
        audioUrl: cloudAudioUrl,
        coverImageUrl: cloudCoverUrl,
        uploadedBy: req.user._id,
        duration: duration,
        status: (req.user.role === 'admin' || req.user.role === 'moderator') ? 'approved' : 'pending'
      });

      await audio.save();
      res.status(201).json({ message: 'Audio uploaded successfully.', audio });
    } catch (err) {
      next(err);
    }
  };

  // === Get Public Audios ===
  exports.getPublicAudios = async (req, res, next) => {
    try {
      const { page, limit, skip } = pageOf(req.query, 50);

      const query = { isPrivate: false, status: 'approved' };
      
      if (req.query.genre && req.query.genre !== 'all') {
        query.genre = new RegExp(`^${safePattern(req.query.genre)}$`, 'i');
      }
      if (req.query.category && req.query.category !== 'all') {
        query.category = new RegExp(`^${safePattern(req.query.category)}$`, 'i');
      }
      if (req.query.artist && req.query.artist !== 'all') {
        query.singer = new RegExp(`^${safePattern(req.query.artist)}$`, 'i');
      }

      const [totalCount, audios] = await Promise.all([
        Audio.countDocuments(query),
        Audio.find(query)
          .select(LIST)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .populate('uploadedBy', 'name username profileImg')
          .lean(),
      ]);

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

  exports.GetAllAudios = async (req,res, next) => {
    try {
      // get all audios
      const audios = await Audio.find({ status: 'approved' });
      res.json({ count: audios.length, audios });
    } catch (err) {
      next(err);
    }
  }

  // === Get My Audios ===
  exports.getMyAudios = async (req, res, next) => {
    try {
      const { page, limit, skip } = pageOf(req.query, 20);

      const totalCount = await Audio.countDocuments({ uploadedBy: req.user._id });
      const audios = await Audio.find({ uploadedBy: req.user._id })
        .populate('uploadedBy', 'name username profileImg')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit);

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
      
      if (!query || query.trim() === "") {
        return res.status(200).json({ audios: [], playlists: [] });
      }

      // Safe regex matching for playlists and users, while Audios use text index
      const regex = new RegExp(safePattern(query), 'i');

      // Optimized native Text Search using the compound text index
      const searchCriteria = {
        $text: { $search: query },
        status: 'approved',
        isPrivate: false
      };

      if (req.query.genre && req.query.genre !== 'all') {
        searchCriteria.genre = new RegExp(`^${safePattern(req.query.genre)}$`, 'i');
      }
      if (req.query.category && req.query.category !== 'all') {
        searchCriteria.category = new RegExp(`^${safePattern(req.query.category)}$`, 'i');
      }
      if (req.query.artist && req.query.artist !== 'all') {
        searchCriteria.singer = new RegExp(`^${safePattern(req.query.artist)}$`, 'i');
      }

      const Playlist = require('../models/playlist.Model');
      const User = require('../models/user.Model');
      const Album = require('../models/album.Model');
      const playlistCriteria = { isPublic: true, status: 'approved', name: regex };
      const albumCriteria = { isPublic: true, status: 'approved', name: regex };
      const userCriteria = { $or: [{ name: regex }, { username: regex }], isActive: true, role: 'artist' };

      // One pass per collection gives both the total and the page.
      const search = async (Model, criteria, fields, owner) => {
        const [r] = await Model.aggregate([
          { $match: criteria },
          { $project: Object.fromEntries(fields.split(' ').map((f) => [f, 1])) },
          { $facet: { total: [{ $count: 'n' }], page: [{ $sort: { createdAt: -1 } }, { $skip: skip }, { $limit: limit }] } },
        ]);
        const items = owner ? await Model.populate(r.page, { path: owner, select: 'name username profileImg', options: { lean: true } }) : r.page;
        return { total: r.total[0]?.n ?? 0, items };
      };
      const LISTS = 'name owner cover coverImageUrl audio songs description isPublic isAlbum status createdAt updatedAt';

      const [songs, lists, people, records] = await remember(JSON.stringify([searchCriteria.$text, req.query.genre, req.query.category, req.query.artist, page, limit]), () => Promise.all([
        search(Audio, searchCriteria, LIST, 'uploadedBy'),
        search(Playlist, playlistCriteria, LISTS, 'owner'),
        search(User, userCriteria, 'name username profileImg createdAt'),
        search(Album, albumCriteria, LISTS, 'owner'),
      ]));
      const { items: audios, total: totalAudios } = songs;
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
      const audio = await Audio.findById(req.params.id);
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
      const audio = await Audio.findById(req.params.id);
      if (!audio) return res.status(404).json({ message: 'Audio not found.' });
      if (audio.uploadedBy.toString() !== req.user._id.toString() && !['admin', 'moderator'].includes(req.user.role)) {
        return res.status(403).json({ message: 'Forbidden. Not your audio.' });
      }

      const { title, genre, isPrivate, singer } = req.body;
      if (title) audio.title = title.trim();
      if (genre) audio.genre = genre.trim();
      if (isPrivate !== undefined) audio.isPrivate = isPrivate === 'true';
      if (singer) {
        if (Array.isArray(singer)) {
          audio.singer = singer.join(',');
        } else if (typeof singer === 'string') {
          audio.singer = singer;
        }
      }

      if (req.files?.cover?.length) {
        try {
          const cloudCoverUrl = await uploadToCloudinary(req.files.cover[0].path, 'streamflow/covers', 'image');
          audio.coverImageUrl = cloudCoverUrl;
        } catch (uploadError) {
          console.error("Cloudinary upload failed during audio update:", uploadError);
        }
      }

      // If the artist updates the song data, it goes back to pending for moderation
      if (audio.uploadedBy.toString() === req.user._id.toString()) {
        audio.status = 'pending';
      }

      await audio.save();
      res.json({ message: 'Audio updated.', audio });
    } catch (err) {
      next(err);
    }
  };

  // === Delete Audio ===
  exports.deleteAudio = async (req, res, next) => {
    try {
      const audio = await Audio.findById(req.params.id);
      if (!audio) return res.status(404).json({ message: 'Audio not found.' });
      if (audio.uploadedBy.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: 'Forbidden. Not your audio.' });
      }

      await audio.deleteOne();
      res.json({ message: 'Audio deleted.' });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Delete Audio ===
  exports.adminDeleteAudio = async (req, res, next) => {
    try {
      const audio = await Audio.findById(req.params.id);
      if (!audio) return res.status(404).json({ message: 'Audio not found.' });

      await audio.deleteOne();
      res.json({ message: 'Audio deleted by admin.' });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Get All Audios ===
  exports.getAdminAllAudios = async (req, res, next) => {
    try {
      // Admin should see ALL audios, regardless of status
      const audios = await Audio.find().populate('uploadedBy', 'name email');
      res.json({ count: audios.length, audios });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Get Pending Audios ===
  exports.getPendingAudios = async (req, res, next) => {
    try {
      const { page, limit, skip } = pageOf(req.query, 50);

      const audios = await Audio.find({ status: 'pending' })
        .populate('uploadedBy', 'name email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit);
        
      const totalCount = await Audio.countDocuments({ status: 'pending' });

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
      const audio = await Audio.findById(req.params.id);
      if (!audio) return res.status(404).json({ message: 'Audio not found.' });
      
      audio.status = 'approved';
      await audio.save();
      res.json({ message: 'Audio approved successfully.', audio });
    } catch (err) {
      next(err);
    }
  };

  // === Admin Reject Audio ===
  exports.rejectAudio = async (req, res, next) => {
    try {
      const audio = await Audio.findById(req.params.id);
      if (!audio) return res.status(404).json({ message: 'Audio not found.' });
      
      audio.status = 'rejected';
      await audio.save();
      res.json({ message: 'Audio rejected successfully.', audio });
    } catch (err) {
      next(err);
    }
  };

  // === Increment Listen Times and Total Listen Seconds ===
  exports.incrementListenTimes = async (req, res, next) => {
    try {
      const audioId = req.params.id;
      const listenedSeconds = Math.max(0, Number(req.body?.listenedSeconds) || 0);
      const isNewPlay = req.body?.isNewPlay !== false;
      
      const incObj = { totalListenSeconds: listenedSeconds };
      if (isNewPlay) {
        incObj.listenTimes = 1;
      }

      const audio = await Audio.findByIdAndUpdate(
        audioId,
        { $inc: incObj },
        { new: true }
      );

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