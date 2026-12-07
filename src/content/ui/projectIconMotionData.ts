/**
 * Kubai Icons hover motion metadata by Kubai (@kubai087), MIT License.
 * https://icons.kubai.design/ · https://github.com/kubai087/kubai-icons
 * Duotone moves from ef31a206cc139fc83fec2ca9397749262f8c033e;
 * Line/Solid fx from 29b163323bb8a6ec228776b122f7ca41800f8c1a.
 */

import type { ProjectIcon } from '../../shared/types';

export interface DuotoneLayerMove {
  x?: number | number[];
  y?: number | number[];
  r?: number | number[];
  s?: number | number[];
  sx?: number | number[];
  sy?: number | number[];
  a?: number | number[];
  w?: number | number[];
  o?: [number, number];
  rest?: Partial<Record<'x' | 'y' | 'r' | 's' | 'sx' | 'sy' | 'a' | 'w', number>>;
}

export interface DuotoneMotionDef {
  moves: Record<string, DuotoneLayerMove>;
  ms?: number;
}

export interface LineFxSpec {
  t: 'beat' | 'bounce' | 'draw' | 'keys' | 'orbit' | 'rotate' | 'shake' | 'turn' | 'wiggle';
  on?: string | (string | string[])[];
  by?: boolean;
  o?: [number, number];
  oBadge?: boolean;
  ms?: number;
  stagger?: number;
  delay?: number;
  amp?: number;
  dir?: 'up' | 'down';
  deg?: number;
  hz?: number;
  dip?: number;
  turns?: number;
  R?: number;
  ghost?: boolean;
  x?: number | number[];
  y?: number | number[];
  r?: number | number[];
  s?: number | number[];
  sx?: number | number[];
  sy?: number | number[];
  gx?: number | number[];
  gy?: number | number[];
  a?: number | number[];
  at?: number[];
  step?: number;
  edge?: [number, number];
  fill?: Partial<Omit<LineFxSpec, 'fill'>>;
}

export const DUOTONE_ICON_MOTIONS: Record<ProjectIcon, DuotoneMotionDef> = {
  "default": {
    "moves": {
      "0": {
        "y": [
          -5.5,
          -4.5
        ]
      }
    }
  },
  "investing": {
    "moves": {
      "all": {
        "sx": [
          -1,
          1,
          1
        ]
      }
    }
  },
  "phone": {
    "moves": {
      "1": {
        "y": [
          -1.5,
          0
        ],
        "a": [
          0,
          1
        ]
      }
    }
  },
  "homework": {
    "moves": {
      "all": {
        "y": [
          -1,
          0
        ],
        "r": [
          -8,
          0
        ],
        "o": [
          8,
          8
        ]
      }
    }
  },
  "writing": {
    "moves": {
      "c0": {
        "y": [
          0.5,
          1.5
        ],
        "r": [
          3,
          6
        ],
        "a": [
          0.7,
          0
        ],
        "o": [
          14,
          4.5
        ]
      },
      "c1": {
        "y": [
          0.5,
          1.5
        ],
        "r": [
          3,
          6
        ],
        "a": [
          0.7,
          0
        ],
        "o": [
          14,
          4.5
        ]
      }
    }
  },
  "pen": {
    "moves": {
      "all": {
        "r": [
          -7,
          5,
          -3,
          1,
          0
        ],
        "o": [
          2,
          14
        ]
      }
    }
  },
  "coding": {
    "moves": {
      "1": {
        "x": [
          -0.5,
          0
        ]
      },
      "2": {
        "x": [
          0.5,
          0
        ]
      }
    }
  },
  "terminal": {
    "moves": {
      "2": {
        "a": [
          0,
          1,
          0,
          1
        ]
      }
    }
  },
  "music": {
    "moves": {
      "all": {
        "y": [
          -0.75,
          -0.6
        ],
        "r": [
          -6,
          -5
        ]
      }
    }
  },
  "popcorn": {
    "moves": {
      "0": {
        "y": [
          -1,
          0,
          -0.5,
          0
        ]
      }
    }
  },
  "travel": {
    "moves": {
      "0": {
        "sx": [
          0,
          1
        ],
        "o": [
          5.667,
          8
        ]
      },
      "2": {
        "sx": [
          0,
          1
        ],
        "o": [
          10.333,
          8
        ]
      }
    }
  },
  "palette": {
    "moves": {
      "all": {
        "x": [
          -0.5,
          0.5,
          -0.5,
          0
        ],
        "y": [
          -0.5,
          0.5,
          -0.5,
          0
        ]
      }
    },
    "ms": 800
  },
  "health": {
    "moves": {
      "0": {
        "s": [
          1.06,
          0.97,
          1
        ],
        "o": [
          8,
          8.5
        ]
      },
      "1": {
        "w": [
          0,
          1
        ]
      }
    }
  },
  "flower": {
    "moves": {
      "0": {
        "s": [
          0.6,
          1
        ],
        "o": [
          8,
          8
        ]
      }
    }
  },
  "lotus": {
    "moves": {
      "all": {
        "r": [
          -8,
          6,
          -3,
          0
        ],
        "o": [
          3,
          13
        ]
      }
    },
    "ms": 800
  },
  "briefcase": {
    "moves": {
      "all": {
        "y": [
          -0.75,
          -0.75,
          -0.75,
          -0.75
        ],
        "r": [
          4,
          -3,
          1.5,
          0
        ],
        "o": [
          8,
          2
        ]
      }
    }
  },
  "chart": {
    "moves": {
      "0": {
        "sy": [
          0,
          1,
          1,
          1
        ],
        "o": [
          8,
          14
        ]
      },
      "1": {
        "sy": [
          0,
          0,
          1,
          1
        ],
        "o": [
          8,
          14
        ]
      },
      "2": {
        "sy": [
          0,
          0,
          0,
          1
        ],
        "o": [
          8,
          14
        ]
      }
    }
  },
  "apple": {
    "moves": {
      "all": {
        "r": [
          6,
          -5,
          2,
          0
        ],
        "o": [
          9.25,
          2.75
        ]
      }
    },
    "ms": 800
  },
  "dumbbell": {
    "moves": {
      "all": {
        "y": [
          -1.25,
          -1
        ]
      }
    }
  },
  "notebook": {
    "moves": {
      "1": {
        "sx": [
          0,
          1
        ],
        "o": [
          7.25,
          5.625
        ]
      }
    }
  },
  "scale": {
    "moves": {
      "1": {
        "a": [
          0.3,
          1
        ]
      }
    }
  },
  "globe": {
    "moves": {
      "1": {
        "sx": [
          -1,
          1
        ]
      }
    }
  },
  "airplane": {
    "moves": {
      "all": {
        "y": [
          -1,
          -1,
          1,
          0
        ],
        "a": [
          1,
          0,
          0,
          1
        ]
      }
    }
  },
  "world": {
    "moves": {
      "1": {
        "r": [
          -40,
          25,
          -12,
          0
        ],
        "o": [
          8,
          8
        ]
      }
    },
    "ms": 900
  },
  "paw": {
    "moves": {
      "all": {
        "y": [
          -1,
          0.25,
          0
        ]
      }
    }
  },
  "people": {
    "moves": {
      "0": {
        "x": [
          1,
          0.75
        ],
        "y": [
          -1.25,
          -1
        ]
      }
    }
  },
  "beaker": {
    "moves": {
      "1": {
        "sy": [
          0.4,
          1
        ],
        "o": [
          8,
          14
        ]
      }
    }
  },
  "clover": {
    "moves": {
      "0": {
        "s": [
          0.75,
          1.06,
          1
        ],
        "o": [
          6.78,
          9.22
        ]
      },
      "1": {
        "s": [
          1,
          0.4,
          1.15,
          1
        ],
        "r": [
          0,
          0,
          90,
          90
        ],
        "o": [
          11.75,
          4.25
        ]
      }
    }
  },
  "heart": {
    "moves": {
      "all": {
        "s": [
          1.1,
          0.94,
          1.06,
          1.06
        ],
        "o": [
          8,
          8.5
        ]
      }
    }
  },
  "research": {
    "moves": {
      "all": {
        "x": [
          -0.75,
          0.75,
          -0.4,
          0
        ],
        "y": [
          0.75,
          -0.75,
          0.4,
          0
        ]
      }
    }
  }
};

export const LINE_ICON_MOTIONS: Record<ProjectIcon, LineFxSpec[]> = {
  "default": [
    {
      "t": "bounce",
      "on": "all",
      "o": [
        12,
        20
      ]
    }
  ],
  "investing": [
    {
      "t": "keys",
      "on": "all",
      "y": [
        -1,
        0.3
      ],
      "r": [
        -4,
        2
      ]
    }
  ],
  "phone": [
    {
      "t": "shake",
      "on": [
        "phone",
        "island"
      ],
      "x": 0.7,
      "ms": 520
    },
    {
      "t": "keys",
      "on": [
        "v1",
        "v2"
      ],
      "ghost": true,
      "a": [
        1,
        1,
        1
      ],
      "ms": 420
    }
  ],
  "homework": [
    {
      "t": "keys",
      "on": [
        "band",
        "board",
        "tassel"
      ],
      "o": [
        12,
        12
      ],
      "y": [
        -1.6,
        0.3
      ],
      "r": [
        -7,
        3
      ]
    },
    {
      "t": "wiggle",
      "on": [
        "tassel"
      ],
      "o": [
        21,
        9
      ],
      "deg": 14,
      "delay": 120
    }
  ],
  "writing": [
    {
      "t": "draw",
      "on": [
        "l1",
        "l2"
      ]
    }
  ],
  "pen": [
    {
      "t": "orbit",
      "on": "all",
      "R": 0.8,
      "turns": 2
    }
  ],
  "coding": [
    {
      "t": "keys",
      "on": [
        "left"
      ],
      "x": [
        -0.8,
        0.2
      ],
      "ms": 300
    },
    {
      "t": "keys",
      "on": [
        "right"
      ],
      "x": [
        0.8,
        -0.2
      ],
      "ms": 300
    }
  ],
  "terminal": [
    {
      "t": "keys",
      "on": [
        "cursor"
      ],
      "a": [
        0,
        1,
        0,
        1
      ],
      "ms": 720
    }
  ],
  "music": [
    {
      "t": "wiggle",
      "on": "all",
      "o": [
        11,
        21
      ],
      "deg": 7,
      "hz": 2.4
    }
  ],
  "popcorn": [
    {
      "t": "keys",
      "on": [
        "holes"
      ],
      "y": [
        1.6
      ],
      "ms": 260
    }
  ],
  "travel": [
    {
      "t": "keys",
      "on": "all",
      "o": [
        12,
        12
      ],
      "sx": [
        0.8,
        1.04
      ],
      "ms": 380
    }
  ],
  "palette": [
    {
      "t": "keys",
      "on": "all",
      "o": [
        20.5,
        3.5
      ],
      "r": [
        -6,
        5
      ],
      "ms": 440
    }
  ],
  "health": [
    {
      "t": "beat",
      "on": "all",
      "o": [
        12,
        12.5
      ]
    },
    {
      "t": "draw",
      "on": [
        "pulse"
      ]
    }
  ],
  "flower": [
    {
      "t": "rotate",
      "on": [
        "petals"
      ],
      "deg": 72
    },
    {
      "t": "keys",
      "on": "all",
      "o": [
        12,
        12
      ],
      "s": [
        0.86,
        1.04
      ]
    }
  ],
  "lotus": [
    {
      "t": "wiggle",
      "on": "all",
      "o": [
        4,
        20
      ],
      "deg": 7,
      "hz": 2.4
    }
  ],
  "briefcase": [
    {
      "t": "wiggle",
      "on": "all",
      "o": [
        12,
        4
      ],
      "deg": 7,
      "hz": 2.4
    }
  ],
  "chart": [
    {
      "t": "keys",
      "on": "all",
      "o": [
        12,
        21
      ],
      "sy": [
        0.3,
        1.05
      ],
      "ms": 420
    }
  ],
  "apple": [
    {
      "t": "wiggle",
      "on": "all",
      "o": [
        13,
        3.5
      ],
      "deg": 6,
      "hz": 2
    }
  ],
  "dumbbell": [
    {
      "t": "keys",
      "on": "all",
      "y": [
        -2,
        0.3
      ],
      "ms": 320
    }
  ],
  "notebook": [
    {
      "t": "draw",
      "on": [
        "l1",
        "l2"
      ]
    }
  ],
  "scale": [
    {
      "t": "keys",
      "on": [
        "cols"
      ],
      "o": [
        12,
        20
      ],
      "sy": [
        0.35,
        1.04
      ]
    }
  ],
  "globe": [
    {
      "t": "turn",
      "on": [
        "west",
        "east",
        "back"
      ],
      "at": [
        -30.74,
        30.74,
        -92.22
      ],
      "step": 61.48,
      "ms": 900,
      "o": [
        12,
        12
      ],
      "edge": [
        66,
        90
      ],
      "fill": {
        "edge": [
          38,
          54
        ]
      }
    }
  ],
  "airplane": [
    {
      "t": "keys",
      "on": "all",
      "x": [
        1.2,
        -0.3
      ],
      "y": [
        -1.2,
        0.3
      ],
      "ms": 340
    }
  ],
  "world": [
    {
      "t": "wiggle",
      "on": [
        "needle"
      ],
      "o": [
        12,
        12
      ],
      "deg": 28,
      "hz": 2
    }
  ],
  "paw": [
    {
      "t": "keys",
      "on": [
        [
          "t0"
        ],
        [
          "t1"
        ],
        [
          "t2"
        ],
        [
          "t3"
        ]
      ],
      "by": true,
      "stagger": 70,
      "y": [
        0.8,
        0
      ],
      "s": [
        0.85,
        1
      ]
    }
  ],
  "people": [
    {
      "t": "bounce",
      "on": [
        [
          "head2",
          "body2"
        ],
        [
          "head1",
          "body1"
        ]
      ],
      "by": true,
      "o": [
        12,
        20
      ],
      "amp": 1.2
    }
  ],
  "beaker": [
    {
      "t": "keys",
      "on": [
        "liquid"
      ],
      "y": [
        -3
      ],
      "ms": 360
    }
  ],
  "clover": [
    {
      "t": "keys",
      "on": [
        "big"
      ],
      "o": [
        11,
        13
      ],
      "s": [
        0.82,
        1.05
      ]
    },
    {
      "t": "keys",
      "on": [
        "small"
      ],
      "o": [
        19,
        5
      ],
      "s": [
        1.3,
        0.6
      ],
      "ms": 380
    }
  ],
  "heart": [
    {
      "t": "beat",
      "on": "all",
      "o": [
        12,
        12.5
      ]
    }
  ],
  "research": [
    {
      "t": "orbit",
      "on": "all",
      "R": 0.9
    }
  ]
};
