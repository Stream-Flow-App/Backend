// Fetches the MongoDB test program once, before the test files start. They run side by side, and on a new
// computer each would download it to the same place and get in the way of the others.
const { MongoBinary } = require('mongodb-memory-server-core/lib/util/MongoBinary');

MongoBinary.getPath().catch((error) => {
  console.error('Could not download MongoDB for the tests:', error.message);
  process.exit(1);
});
