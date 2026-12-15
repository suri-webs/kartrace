export const CAR_CATALOG = [
  {
    id: 'cartoon_coupe',
    name: 'Retro Coupe',
    file: '/cartoon_car.glb',
    targetLength: 3.2,
    wheelStrategy: 'axles',
    frontWheelYawFix: -0.3403,
    wheelAlignments: {
      FL: { yaw: -0.3403, camber: 0 },
      FR: { yaw: -0.3403, camber: 0 }
    },
    paintMat: 'material',
    glassMats: ['windows'],
    hideAlwaysMats: ['chairs'],
    hideAiMats: ['dash', 'grill'],
    rearLightMat: 'rear_lights',
    decimateCell: 0.014,
    exhaustRatioX: 0.34,
    exhaustY: 0.23
  },
  {
    id: 'cartoon_sports',
    name: 'Cartoon GT',
    file: '/cartoon_sports_car.glb',
    targetLength: 3.2,
    wheelStrategy: 'quadrants',
    frontWheelYawFix: 0,
    paintMat: 'body',
    glassMats: ['glass'],
    hideAlwaysMats: [],
    hideAiMats: [],
    rearLightMat: 'light',
    decimateCell: 0,
    exhaustNode: 'exeost',
    exhaustRatioX: 0.30,
    exhaustY: 0.24
  },
  {
    id: 'awesome_jdm',
    name: 'Widebody JDM',
    file: '/3d_awesome_cartoon_car.glb',
    targetLength: 3.2,
    wheelStrategy: 'named_jdm',
    frontWheelYawFix: 0.4800,
    wheelAlignments: {
      FL: { yaw: 0.4800, camber: -0.1571 },
      FR: { yaw: 0.4800, camber: 0.1571 },
      RL: { yaw: 0, camber: -0.1396 },
      RR: { yaw: 0, camber: 0.1396 }
    },
    paintMat: 'car_body',
    glassMats: [],
    hideAlwaysMats: [],
    hideAiMats: [],
    rearLightMat: null,
    decimateCell: 0.014,
    exhaustNode: 'exhaust',
    exhaustRatioX: 0.24,
    exhaustY: 0.26
  }
];

export function getCarMeta(carId) {
  return CAR_CATALOG.find((c) => c.id === carId) || CAR_CATALOG[0];
}
