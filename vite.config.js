import { defineConfig } from 'vite';
import fs from 'fs';
import path from 'path';
import { attachWebSocketServer } from './server/multiplayerServer.js';

function serveRootAssets() {
  // Maps public runtime URLs -> organized assets/ subfolders
  const assetMap = new Map([
    // Cars
    ['/cartoon_sports_car.glb', 'assets/models/cars/cartoon_sports_car.glb'],
    ['/3d_awesome_cartoon_car.glb', 'assets/models/cars/3d_awesome_cartoon_car.glb'],
    ['/fennec_-_rocket_league_car.glb', 'assets/models/cars/fennec_-_rocket_league_car.glb'],
    ['/cyberpunk_car.glb', 'assets/models/cars/cyberpunk_car.glb'],
    ['/modern_cartoon_sports_car.glb', 'assets/models/cars/modern_cartoon_sports_car.glb'],
    ['/car.glb', 'assets/models/cars/car.glb'],
    ['/flintstone_car.glb', 'assets/models/cars/flintstone_car.glb'],
    ['/steam-powered_car.glb', 'assets/models/cars/steam-powered_car.glb'],
    ['/hcr_race_car.glb', 'assets/models/cars/hcr_race_car.glb'],
    ['/hcr2_rally_car.glb', 'assets/models/cars/hcr2_rally_car.glb'],
    ['/hcr2_sports_car.glb', 'assets/models/cars/hcr2_sports_car.glb'],
    ['/hunter_toy_bootlegger.glb', 'assets/models/cars/hunter_toy_bootlegger.glb'],
    ['/moonlace_-_carriage.glb', 'assets/models/cars/moonlace_-_carriage.glb'],
    // Maps
    ['/race_track.glb', 'assets/models/maps/race_track.glb'],
    ['/map_slsg.glb', 'assets/models/maps/map_slsg.glb'],
    ['/map_xs02.glb', 'assets/models/maps/map_xs02.glb'],
    ['/map_hd.glb', 'assets/models/maps/map_hd.glb'],
    ['/map_njxz.glb', 'assets/models/maps/map_njxz.glb'],
    ['/map_xszy_03_900th_model.glb', 'assets/models/maps/map_xszy_03_900th_model.glb'],
    ['/map_cjscc_01.glb', 'assets/models/maps/map_cjscc_01.glb'],
    // Weapons & props
    ['/super_mario_box.glb', 'assets/models/weapons/super_mario_box.glb'],
    ['/ultrakill_rocket_launcher_remake_fixed_fan_art.glb', 'assets/models/weapons/ultrakill_rocket_launcher_remake_fixed_fan_art.glb'],
    ['/snow_conversor_snowball_launcher.glb', 'assets/models/weapons/snow_conversor_snowball_launcher.glb'],
    ['/energy_gun.glb', 'assets/models/weapons/energy_gun.glb'],
    ['/drone.glb', 'assets/models/weapons/drone.glb'],
    // Characters
    ['/racer_girl.glb', 'assets/models/characters/racer_girl.glb'],
    ['/hinata_bikini.glb', 'assets/models/characters/hinata_bikini.glb'],
    ['/hinata.glb', 'assets/models/characters/hinata.glb'],
    ['/hooters_ingrid.glb', 'assets/models/characters/hooters_ingrid.glb'],
    ['/asuka_langley_evangelion_t-pose_3d_model.glb', 'assets/models/characters/asuka_langley_evangelion_t-pose_3d_model.glb'],
    ['/race_driver.glb', 'assets/models/characters/race_driver.glb'],
    // Loading backgrounds
    ['/boot-bg.jpg', 'assets/images/loading/boot-bg.jpg'],
    ['/boot-bg-coastal.jpg', 'assets/images/loading/boot-bg-coastal.jpg'],
    ['/boot-bg-lotus.jpg', 'assets/images/loading/boot-bg-lotus.jpg'],
    ['/boot-bg-plaza.jpg', 'assets/images/loading/boot-bg-plaza.jpg'],
    ['/boot-bg-sunset.jpg', 'assets/images/loading/boot-bg-sunset.jpg'],
    // UI icons
    ['/ui-hero-car.png', 'assets/images/ui/ui-hero-car.png'],
    ['/ui-settings-gear.png', 'assets/images/ui/ui-settings-gear.png'],
    ['/ui-flag-icon.png', 'assets/images/ui/ui-flag-icon.png'],
    ['/ui-turbo-clash-logo.png', 'assets/images/ui/ui-turbo-clash-logo.png'],
    // Driver thumbnails
    ['/ui-driver-pro.png', 'assets/images/drivers/ui-driver-pro.png'],
    ['/ui-driver-hinata.png', 'assets/images/drivers/ui-driver-hinata.png'],
    ['/ui-driver-kimono.png', 'assets/images/drivers/ui-driver-kimono.png'],
    ['/ui-driver-moto.png', 'assets/images/drivers/ui-driver-moto.png'],
    ['/ui-driver-ingrid.png', 'assets/images/drivers/ui-driver-ingrid.png'],
    ['/ui-driver-asuka.png', 'assets/images/drivers/ui-driver-asuka.png'],
    ['/ui-driver-latch.png', 'assets/images/drivers/ui-driver-latch.png'],
    // Map thumbnails
    ['/ui-map-gp.jpg', 'assets/images/maps/ui-map-gp.jpg'],
    ['/ui-map-city.jpg', 'assets/images/maps/ui-map-city.jpg'],
    ['/ui-map-lowpoly.jpg', 'assets/images/maps/ui-map-lowpoly.jpg'],
    ['/ui-map-hd.jpg', 'assets/images/maps/ui-map-hd.jpg'],
    ['/ui-map-njxz.jpg', 'assets/images/maps/ui-map-njxz.jpg'],
    ['/ui-map-xszy.jpg', 'assets/images/maps/ui-map-xszy.jpg'],
    // Car thumbnails
    ['/ui-car-ae86.png', 'assets/images/cars/ui-car-ae86.png'],
    ['/ui-car-180sx.png', 'assets/images/cars/ui-car-180sx.png'],
    ['/ui-car-fennec.png', 'assets/images/cars/ui-car-fennec.png'],
    ['/ui-car-quadra.png', 'assets/images/cars/ui-car-quadra.png'],
    ['/ui-car-ferrari.png', 'assets/images/cars/ui-car-ferrari.png'],
    ['/ui-car-abarth.png', 'assets/images/cars/ui-car-abarth.png'],
    ['/ui-car-flintstone.png', 'assets/images/cars/ui-car-flintstone.png'],
    ['/ui-car-steamer.png', 'assets/images/cars/ui-car-steamer.png']
  ]);

  const attachMiddleware = (middlewares) => {
    middlewares.use((req, res, next) => {
      const cleanUrl = decodeURIComponent((req.url || '').split('?')[0]);
      const mapped = assetMap.get(cleanUrl);
      if (mapped) {
        const filePath = path.resolve(process.cwd(), mapped);
        if (fs.existsSync(filePath)) {
          const stat = fs.statSync(filePath);
          const contentType = cleanUrl.endsWith('.jpg')
            ? 'image/jpeg'
            : cleanUrl.endsWith('.png')
              ? 'image/png'
              : 'model/gltf-binary';
          const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
          const lastModified = stat.mtime.toUTCString();
          res.setHeader('Content-Type', contentType);
          res.setHeader('ETag', etag);
          res.setHeader('Last-Modified', lastModified);
          res.setHeader('Cache-Control', 'public, max-age=86400');
          if (req.headers['if-none-match'] === etag || req.headers['if-modified-since'] === lastModified) {
            res.statusCode = 304;
            res.end();
            return;
          }
          res.setHeader('Content-Length', stat.size);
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
      for (const [pubUrl, relSrc] of assetMap) {
        const src = path.resolve(process.cwd(), relSrc);
        const dest = path.resolve(outDir, '.' + pubUrl);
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
