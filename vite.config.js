import { defineConfig } from 'vite';
import fs from 'fs';
import path from 'path';
import { attachWebSocketServer } from './server/multiplayerServer.js';

function serveRootAssets() {
  const assetFiles = new Set([
    '/cartoon_sports_car.glb',
    '/3d_awesome_cartoon_car.glb',
    '/fennec_-_rocket_league_car.glb',
    '/cyberpunk_car.glb',
    '/modern_cartoon_sports_car.glb',
    '/car.glb',
    '/flintstone_car.glb',
    '/steam-powered_car.glb',
    '/race_track.glb',
    '/map_slsg.glb',
    '/map_xs02.glb',
    '/map_hd.glb',
    '/map_njxz.glb',
    '/map_xszy_03_900th_model.glb',
    '/super_mario_box.glb',
    '/ultrakill_rocket_launcher_remake_fixed_fan_art.glb',
    '/snow_conversor_snowball_launcher.glb',
    '/energy_gun.glb',
    '/racer_girl.glb',
    '/hinata_bikini.glb',
    '/hinata.glb',
    '/hooters_ingrid.glb',
    '/asuka_langley_evangelion_t-pose_3d_model.glb',
    '/race_driver.glb',
    '/boot-bg.jpg',
    '/ui-hero-car.png',
    '/ui-settings-gear.png',
    '/ui-flag-icon.png',
    '/ui-driver-pro.png',
    '/ui-driver-hinata.png',
    '/ui-driver-kimono.png',
    '/ui-driver-moto.png',
    '/ui-map-gp.jpg',
    '/ui-map-city.jpg',
    '/ui-map-lowpoly.jpg',
    '/ui-map-hd.jpg',
    '/ui-map-njxz.jpg',
    '/ui-map-xszy.jpg',
    '/ui-car-ae86.png',
    '/ui-car-180sx.png',
    '/ui-car-fennec.png',
    '/ui-car-quadra.png',
    '/ui-car-ferrari.png',
    '/ui-car-abarth.png'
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
          res.setHeader('Cache-Control', 'public, max-age=86400');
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
      if (server.httpServer) {
        attachWebSocketServer(server.httpServer, { path: '/ws' });
      }
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares);
      if (server.httpServer) {
        attachWebSocketServer(server.httpServer, { path: '/ws' });
      }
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
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three-mesh-bvh')) return 'vendor-bvh';
          if (id.includes('node_modules/three')) return 'vendor-three';
        }
      }
    }
  }
});
