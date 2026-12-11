import { createApp } from './app';
import { loadEnv } from './config/env';

const { port } = loadEnv();
const app = createApp();

app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});
