import { defineConfig } from 'vite';
import fs from 'fs';
import path from 'path';

function serveRootAssets() {
  const assetFiles = new Set([
    '/cartoon_car.glb',
    '/cartoon_sports_car.glb',
    '/3d_awesome_cartoon_car.glb',
    '/race_track.glb',
    '/city_speedway_v2.glb',
    '/low_poly_race_track.glb',
    '/map_hd.glb',
    '/map_xsbn_2cs.glb',
    '/map_njxz.glb'
  ]);
  const attachMiddleware = (middlewares) => {
    middlewares.use((req, res, next) => {
      const cleanUrl = decodeURIComponent((req.url || '').split('?')[0]);
      if (assetFiles.has(cleanUrl)) {
        const filePath = path.resolve(process.cwd(), '.' + cleanUrl);
        if (fs.existsSync(filePath)) {
          const stat = fs.statSync(filePath);
          res.setHeader('Content-Type', 'model/gltf-binary');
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
