const app = require('./app');
const PORT = process.env.PORT || 3000;

app.ready
  .then(() => app.listen(PORT, () => console.log('Server is running on port: ' + PORT)))
  .catch((err) => {
    console.error('❌ The server could not start:', err.message);
    process.exit(1);
  });
