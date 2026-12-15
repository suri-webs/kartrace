export const CAR_CATALOG = [
  {
    id: 'cartoon_sports',
    name: 'Cartoon GT',
    file: '/cartoon_sports_car.glb',
    targetLength: 3.2,
    wheelStrategy: 'quadrants',
    frontWheelYawFix: 0,
    paintMat: 'body',
    glassMats: ['glass'],
    cockpit: { x: 0.0, y: 0.96, z: -0.26, lookHeight: 0.89 },
    hideAlwaysMats: [],
    hideAiMats: [],
    rearLightMat: 'light',
    decimateCell: 0,
    roofY: 0.548,
    roofZ: -0.08,
    exhaustNode: 'exeost',
    exhaustTips: [[0.355, -0.360, -1.582]],
    exhaustTipYaw: -0.14,
    brakeLightLenses: [
      { x: 0.46, y: 0.058, z: -1.524, w: 0.37, h: 0.10 },
      { x: -0.46, y: 0.058, z: -1.524, w: 0.37, h: 0.10 }
    ]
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
    glassMats: ['window'],
    cockpit: { x: 0.0, y: 0.99, z: -0.18, lookHeight: 0.92 },
    hideAlwaysMats: [],
    hideAiMats: [],
    rearLightMat: null,
    decimateCell: 0,
    roofY: 0.625,
    roofZ: -0.10,
    exhaustNode: 'exhaust',
    exhaustTips: [[0.322, -0.377, -1.598]],
    exhaustTipYaw: -0.14,
    brakeLightLenses: [
      { x: 0.46, y: 0.056, z: -1.523, w: 0.39, h: 0.10 },
      { x: -0.46, y: 0.056, z: -1.523, w: 0.39, h: 0.10 }
    ]
  },
  {
    id: 'fennec',
    name: 'Fennec RL',
    file: '/fennec_-_rocket_league_car.glb',
    targetLength: 3.2,
    modelRotY: -Math.PI / 2,
    wheelStrategy: 'node_quadrants',
    wheelNodes: ['alphafrfennec', 'alphaflfennec', 'alphabrfennec', 'alphablfennec'],
    frontWheelYawFix: 0,
    paintMat: 'fennec_-_body',
    glassMats: ['window'],
    cockpit: { x: 0.0, y: 0.92, z: -0.18, lookHeight: 0.86 },
    hideAlwaysMats: [],
    hideAiMats: [],
    rearLightMat: null,
    decimateCell: 0,
    roofY: 0.565,
    roofZ: -0.14,
    exhaustTips: [
      [0.26, -0.32, -1.56],
      [-0.26, -0.32, -1.56]
    ],
    brakeLightLenses: [
      { x: 0.50, y: 0.04, z: -1.55, w: 0.30, h: 0.09 },
      { x: -0.50, y: 0.04, z: -1.55, w: 0.30, h: 0.09 }
    ]
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk GT',
    file: '/cyberpunk_car.glb',
    targetLength: 3.2,
    modelRotY: 0,
    wheelStrategy: 'node_quadrants',
    wheelNodes: ['fwheelsl', 'bwheelsl', 'bwheelsl1'],
    frontWheelYawFix: 0,
    paintMat: null,
    glassMats: [],
    glassNodes: ['fwindowl', 'bwindowl', 'swindow1l'],
    forceOpaqueMats: ['1001', '1002'],
    cockpit: { x: 0.16, y: 0.94, z: -0.22, lookHeight: 0.87 },
    hideAlwaysMats: [],
    hideAiMats: [],
    rearLightMat: null,
    decimateCell: 0,
    roofY: 0.54,
    roofZ: -0.28,
    exhaustTips: [
      [0.385, -0.264, -1.52],
      [-0.385, -0.264, -1.52]
    ],
    brakeLightLenses: [
      { x: 0.36, y: -0.11, z: -1.55, w: 0.36, h: 0.08 },
      { x: -0.36, y: -0.11, z: -1.55, w: 0.36, h: 0.08 }
    ]
  },
  {
    id: 'modern_sports',
    name: '488 Cartoon',
    file: '/modern_cartoon_sports_car.glb',
    targetLength: 3.2,
    modelRotY: 0,
    wheelStrategy: 'node_quadrants',
    wheelNodes: ['bonewheelfl', 'bonewheelfr', 'bonewheelrl', 'bonewheelrr'],
    frontWheelYawFix: 0,
    paintMat: '488_paint',
    glassMats: ['488_glass'],
    cockpit: { x: 0.0, y: 0.95, z: -0.18, lookHeight: 0.88 },
    hideAlwaysMats: ['488_shadow'],
    hideAiMats: [],
    rearLightMat: null,
    decimateCell: 0,
    roofY: 0.61,
    roofZ: -0.08,
    exhaustTips: [
      [0.22, -0.34, -1.56],
      [-0.22, -0.34, -1.56]
    ],
    brakeLightLenses: [
      { x: 0.56, y: 0.16, z: -1.54, w: 0.28, h: 0.12 },
      { x: -0.56, y: 0.16, z: -1.54, w: 0.28, h: 0.12 }
    ]
  },
  {
    id: 'cartoon_racer',
    name: 'Aero Racer',
    file: '/car.glb',
    targetLength: 3.2,
    modelRotY: -Math.PI / 2,
    wheelStrategy: 'node_quadrants',
    wheelNodes: ['nodeid247160'],
    frontWheelYawFix: 0.2447,
    paintMat: null,
    glassMats: [],
    cockpit: { x: 0.16, y: 0.98, z: -0.32, lookHeight: 0.91 },
    hideAlwaysMats: [],
    hideAiMats: [],
    rearLightMat: null,
    decimateCell: 0,
    roofY: 0.55,
    roofZ: -0.08,
    exhaustTips: [[-0.339, -0.48, -1.52]],
    brakeLightLenses: [
      { x: 0.45, y: -0.18, z: -1.54, w: 0.26, h: 0.09 },
      { x: -0.45, y: -0.18, z: -1.54, w: 0.26, h: 0.09 }
    ]
  }
];

export function getCarMeta(carId) {
  return CAR_CATALOG.find((c) => c.id === carId) || CAR_CATALOG[0];
}
