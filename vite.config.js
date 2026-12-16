import { defineConfig } from 'vite';
import fs from 'fs';
import path from 'path';

function serveRootAssets() {
  const assetFiles = new Set([
    '/cartoon_sports_car.glb',
    '/3d_awesome_cartoon_car.glb',
    '/fennec_-_rocket_league_car.glb',
    '/cyberpunk_car.glb',
    '/modern_cartoon_sports_car.glb',
    '/car.glb',
    '/race_track.glb',
    '/map_slsg.glb',
    '/map_xs02.glb',
    '/map_hd.glb',
    '/map_njxz.glb',
    '/super_mario_box.glb',
    '/ultrakill_rocket_launcher_remake_fixed_fan_art.glb',
    '/snow_conversor_snowball_launcher.glb',
    '/energy_gun.glb',
    '/boot-bg.jpg',
    '/weapon-rocket.png',
    '/weapon-snowball.png',
    '/weapon-energy.png'
  ]);
  const attachMiddleware = (middlewares) => {
    middlewares.use((req, res, next) => {
      const cleanUrl = decodeURIComponent((req.url || '').split('?')[0]);
      if (assetFiles.has(cleanUrl)) {
        const filePath = path.resolve(process.cwd(), '.' + cleanUrl);
        if (fs.existsSync(filePath)) {
          const stat = fs.statSync(filePath);
          const contentType = cleanUrl.endsWith('.jpg')
            ? 'image/jpeg'
            : cleanUrl.endsWith('.png')
              ? 'image/png'
              : 'model/gltf-binary';
          res.setHeader('Content-Type', contentType);
          res.setHeader('Content-Length', stat.size);
          res.setHeader('Cache-Control', 'public, max-age=3600');
          fs.createReadStream(filePath).pipe(res);
          return;
        }
      }
      next();
    });
  };
  return {
    name: 'serve-root-glb-assets',
    configureServer(server) {
      attachMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares);
    },
    writeBundle(options) {
      const outDir = path.resolve(process.cwd(), options.dir || 'dist');
      for (const rel of assetFiles) {
        const src = path.resolve(process.cwd(), '.' + rel);
        const dest = path.resolve(outDir, '.' + rel);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
    }
  };
}

export default defineConfig({
  plugins: [serveRootAssets()],
  server: {
    port: 5173,
    open: false
  },
  build: {
    target: 'esnext'
  }
});
