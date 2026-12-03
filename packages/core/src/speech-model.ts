/**
 * The one speech model Chord loads (S21): Parakeet TDT 0.6b v3 by NVIDIA (CC BY 4.0), int8, converted. Written by
 * scripts/speech-model/pins.mjs; never by hand. A module of its own, so only what loads the model carries the list.
 */

export interface SpeechModelFile {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  /** The SHA-256 of each `SPEECH_MODEL_PART` bytes, in order; the last is of what's left. */
  readonly parts: readonly string[];
}

export const SPEECH_MODEL_PART = 16 * 1024 * 1024;

export const SPEECH_MODEL: readonly SpeechModelFile[] = [
  {
    name: 'encoder.onnx',
    size: 42497610,
    sha256: '2d3bacf0c718dab3f5027e67761876f6cc00be2ee7c0f760097e2a2dc45e727b',
    parts: [
      '750ff901f8351e69ed77579c9fad13f5b5f0805a59eec7adf10b509619f9f08d',
      '2a2915ad465077e07aa9dbe7c417e593cca11551e25281de3819b607685edc20',
      '9fd5a4514e22a3e1847786c937bba69569b9ef6e21c7874071c9bcc1d1497567',
    ],
  },
  {
    name: 'encoder.data',
    size: 609820416,
    sha256: 'd6499fbd8297d5d1299364cda8466edfe1d740676fdf2b09d0c62661ced4a9ed',
    parts: [
      'ac6b01d9ccd1a5d4e24889e0cbd05cd2b9a78bbce0117b79b9bdc1de812f2701',
      '9c8c234f569695ccd6f12617d80a1371e9e101775cc379d50a8a1749bd28a4e1',
      'd44ac25af669a1f45b0ea073c49e44c0341973e6a61b819e8ff15d8a4c1ce426',
      '00173b59094cd665ed66e801d377119672760869fa56b8e0a388a9f2524f4090',
      '659c2c0579460df24ca9f715558da6585a987c7c651365afebcfb2b42b0bf6ba',
      '1eda524387c59c2122246395e360ac9d87e44d73382ae819166dbaf3a5e736e0',
      '8c6dbbc7df40a30dece1e254a72f60c70ebc106f73449fe35087d2b0c8edcf10',
      '93293addacb0fc6470cc58fd57c5d0a663d2b15fa2a6a9c8cfd4b511d758dcf8',
      'feef262d3625f6e35bd089bed7808adb60132af6baa2aecc2b0de220a2a80fe8',
      '2b589433b2744f29df41790fde7402815ca86e9b18c2c96a7c906e4d99b3ef01',
      '4403cd0b4ce5c046282ee1dd265e4b4c30bde67b9a883c9e261e9321f315e4d6',
      '6bc6dc84457e28b369c1fdafea3fc2ea8b57041803bc5a1cf8bfd0209e7e11d5',
      'e0005c165fdf8d760da74c5c893381dcf9974a9f18f7e854ee55c00d87ade6ba',
      'ee987835ef7330b5b73be4273b75ad361de1b30dce218b036e0b8569e2550cc2',
      'b5c6b5aec0737e4dd5f3bae198ef67272dcec862ccb19241b8d4b2aab60c5a9d',
      '1fc3eba2d7dec17528fcd0aa536c208abaaf414c32abbe6837df0d3d7d5cacc9',
      'f4adfb38e98a732efa0053cbfa3cfb0231582403005f8b3782ccbce69225e51f',
      '7201a41f01ed8d5060edd6e335c78cc5876c54f49b477eb5167e67f2cf615b59',
      '01aba4d709c6e53a3d5cbf3dcd617e44293b7903ea7bd040f2dd0ea3156575b8',
      'a57bb198e492f01a2a3ad461f132d4fa323d85aa4bd7a1d97ba2d5c782ea1858',
      '614c77ab7c299cb9829fadc0191e497d2822cbdd07742423d868db5ef7e28f8b',
      'e39c6955548a69d87ede281854a8ee34caf1cb74e79bdd4f27ba2f511bbbdbac',
      '7c815590522b9d8cc375043acfb45578cfeee73e8c581532bd0ce1c002cf527b',
      '8a49f647416f7c6b408d42b8dbdb5306d6047b3a7fc2e68740661765ed521e34',
      '93d4ffd8f9b8db5b7d5ccc31b5a30218d342408766ec25b9aa85da01568bbe63',
      'dd32f6ac17af6dff94852edebfacee819a2d651d00811ac9ced9baf8fef3dc50',
      '275755ca646f0bcd287dd81225fdf285971a1b183e5092726c5f37f4cd9d5032',
      '70155e4fc244579a2249c20d10a34bbf90147b2ec24ce62057ba829a5fc1e6dd',
      '57149dc305d17eead8678b32601c95196149c2422f43b0ae374b29028faaff9e',
      '62f657f592b702ac2e66e29a7f0788dc40f92af003962edcf618ac4853c53081',
      '8d5aba0fd81b3f66d515af76543d6fa7316c9b842ad8c1f192936751c8cc1a1b',
      'a2ca01403bb43579a45e0ad5e64c9e071c65bfcc7c46066c5ddab66706969076',
      '6d743e2723522947d420be12a4a678bbe530d4ef75aa6eba766b08d077bf0b98',
      '3c0e68a8b9a6dec9d5d91cea8ee0ebae5b170809ee538a12ada44dad16f2ae59',
      'a53bd6da61fdd2057bd28d0376efe7e4bca3efa6d83e713ecce955b60aad3f5c',
      'd7a2776414f0c36990e7f1977d4c52ed04f900fb5f21c7f1d1b5f77d6c1cc23d',
      '95c25d0773b7aef6961043799ec7e1bfde406406ead8983e8c1ce81f44827375',
    ],
  },
  {
    name: 'decoder.int8.onnx',
    size: 11845274,
    sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5',
    parts: [
      '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5',
    ],
  },
  {
    name: 'joiner.int8.onnx',
    size: 6355277,
    sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98',
    parts: [
      'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98',
    ],
  },
  {
    name: 'tokens.txt',
    size: 93939,
    sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
    parts: [
      'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
    ],
  },
];

/** The model's list of words' bits: main's own, never the engine page's. */
export const SPEECH_TOKENS = 'tokens.txt';

/** The last token in it: nothing said. */
export const SPEECH_BLANK = 8192;
