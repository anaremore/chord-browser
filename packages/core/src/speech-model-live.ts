/**
 * Nemotron Speech Streaming 0.6b by NVIDIA (NVIDIA Open Model License), int8, converted, in steps of 1.12 s (S21, #724): what Chord
 * loads of it. Written by scripts/speech-model/pins.mjs; never by hand.
 */
import type { SpeechModelFile } from './speech-model';

export const LIVE_MODEL: readonly SpeechModelFile[] = [
  {
    name: 'encoder.onnx',
    size: 42773089,
    sha256: 'fa8fadb7422b2530fc1fa54835b3bc96509d7188188bc5704667d7a06471bb65',
    parts: [
      '81eafd15540b3cf88689d0637fa93a9d0b028bcc670b0e25792f1401ed582e79',
      '36de3684f9d5f2420a3511b00b163cebea2fb06fb2dfb99ba6365c00ce920a11',
      'ac9214fcff4d648f24108ff4c6d2aa3d5df731fddf47e625d2e0fa99974432f6',
    ],
  },
  {
    name: 'encoder.data',
    size: 610180864,
    sha256: '573940d010b20ca295f52c9e60358e6e67a8ed68e4c65683876a23d11e6e18b3',
    parts: [
      '9552269156edc63a388d7fae44e3ef2f8cf202643f0bddb58d7919a1fc6b8369',
      '4db3793d58bf0da58c1a47f43ff1928703c149b756aca543d7b525be11160de0',
      '961c4d722f6698ca8adf7fdc0311e256aaa69321344bc2bde82968db14009320',
      '2e48c2cd85e35e733cf65f1b96c0b71fdb200ac79f1598fedfb52701d80efafd',
      'bb85db552ed438a2d055369b0165e9cdb560ae7fb4b84b5df6d9ebec019080be',
      '3d38a83e18f8cb10ad055c33cd3f4e2cb54b504b948fa7317967f2225b96471b',
      'ac622fe7044be3ee1ce1b54eb930218b9ecb12ab7fdcb16df5aaa83961e0ccbc',
      '8f1effd68f613b30f91d9482d0e26a17fdf4c8ef56ac473de458b54bb4b53dfd',
      '1f9491b5543029c21540c86be05aaf1cbde53efc47c40603d3345bfe3441b977',
      '2c3df44204190b92daa4945a2ef843d95acc3245920ed024113c4391327cdf3c',
      'da42022b500827f3fc0e4ab9e73d8987a13ac3407f62510d5f5c353955f939a5',
      'da1f13cb6b67311f9c5bc816b273fd0e923506516efb031ec1f0f8c4efa30705',
      '9e6f88125950376178755c2da9b82ea8a8fde01dec2b8196ded24c41ba39e94a',
      'b50bfd48b7da0664b3fea1573c2ca83b69bb70299c1c09079f41d5b8439f362c',
      'c5dbd67e9ae065df0cd18fa9eeaddcee9e535380ae93807bb1cdcaa396391ef3',
      'a81f0267371cc6c7419f78cea4ef69b51fc3eaebab04934577d135dc0f92881c',
      '157f1d247345b7fbc69f0bfb9cf4b345aa4bbafa82d5805c22f38d62918a9101',
      'd9109a4fd8e5c2a4148c0cca80d7776f01e913a066d1a12514b6e6c9c45a7cbd',
      '734045ee02be8ac5168d74beeec593a1106b9719e6994ac3ed7254b3b12e73ee',
      '12fc8c7d69533b4bccf026034968bf8b250a8a1f0cd78f828035b3c68b26b9e9',
      'be0fdd1123e2c20c8b16ade8204d05fa7b6108b486096b1adb0b6da2fd262be3',
      'b85b775b0b8b5de6b0bdc20d06d00ac56712e94d2c8a1f622f8afd62398654ee',
      '1a55ac42656ff8e229624c795405c0e8b5307a039e78b04fa3a96e9d7ab55f47',
      '313be1764981d0f77e20a7cca2c66ac8d74848d1fce7499fade0a46f39f0316b',
      '641f1f838899e4e70175932523266631af02f34054d4d3cb0f6ec78d902ed712',
      '4a5c2d19fcde0b50b66a8090bfa9768a0d24bd6200d27bca3cd6ce1938c3f764',
      'df6fc677d04912e8c6212160712a7f96d411cbf23ee447b70355108ca87a5fa7',
      '1ec14d64a1ab16b963360f2769a90b7cbba3ac38cdcded8e302072bfa6377bd8',
      'dc95f966e8ba6d15e01de5bfbc27efa4d8bd26a9d15169be9242dd03506817dd',
      'eb633a164f3cb3fffe0d11ab33121f7b2387529bf42289ba222755b96ecd1ee1',
      'a0a0ea5a82d76a5da833fc3539a58274a1386c0c61e2268c96e0729de9bbdef0',
      '1e08f09f2b321d56e3b62d4a1f5e9cdb1909e31fe9eaa7c7526dc382e9d54b7b',
      'f94b6eac1a82fc0c9345d67074b0d6162ee617731095e3d966facc327af6a2ec',
      '1f8686e3fc8ddb9c61689b5688eb5d61cfe0018486a9551609b0d11757041ad4',
      'aa91ec5f51a4579b4a73e6bb51eeec032cab340bef5114c0b83fd1173fb14673',
      '7773b7c86cb23e30fc4610193ba8881f04c662571cabdf8bd8d2a3080c106f8a',
      '025f0a682f712356cedfeab26c67c4a6cbd2d9fda564163cdb13eb07fdaab405',
    ],
  },
  {
    name: 'decoder.int8.onnx',
    size: 7257753,
    sha256: '0be9702c2f427a2b6bb241d298e0d3836a558de1f5b9fd3018f1cce6e2b3fa98',
    parts: [
      '0be9702c2f427a2b6bb241d298e0d3836a558de1f5b9fd3018f1cce6e2b3fa98',
    ],
  },
  {
    name: 'joiner.int8.onnx',
    size: 1735862,
    sha256: 'a35eac38a22ebceb04d230ed7afe0d68f446ba6914a036b97f14fece95967e23',
    parts: [
      'a35eac38a22ebceb04d230ed7afe0d68f446ba6914a036b97f14fece95967e23',
    ],
  },
  {
    name: 'tokens.txt',
    size: 8952,
    sha256: 'dc0b4584ab2e4ddbf888425c076c61b736e7356a015250db7d307e6f1a8188ff',
    parts: [
      'dc0b4584ab2e4ddbf888425c076c61b736e7356a015250db7d307e6f1a8188ff',
    ],
  },
];

/** The last token in its list: nothing said. */
export const LIVE_BLANK = 1024;
