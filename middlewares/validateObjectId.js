const { isId } = require('../utils/ids');

module.exports = function validateObjectId(req, res, next) {
  if (!isId(req.params.id)) {
    return res.status(400).json({ message: "Invalid ID format." });
  }
  next();
};
