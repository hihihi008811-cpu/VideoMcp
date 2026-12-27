// Emotion tags: how they are read, counted and turned into each engine's controls.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  autoTag,
  billedText,
  deviceSegments,
  hasTags,
  MOODS,
  parseTags,
  stripTags,
  toSsml,
} from '../shared/emotions';
import { geminiContent } from '../worker/src/lib/voice/providers';

test('a mood holds until the next tag, in English or Vietnamese', () => {
  assert.deepEqual(parseTags('Chào. [vui] Hay quá [1] nhé. [NGHỈ] [sad] Bye [long  pause]'), [
    { mood: 'neutral', text: 'Chào.' },
    { mood: 'happy', text: 'Hay quá [1] nhé.' },
    { mood: 'happy', effect: 'pause' },
    { mood: 'sad', text: 'Bye' },
    { mood: 'sad', effect: 'longPause' },
  ]);
  // Ordinary brackets are not tags.
  assert.equal(hasTags('Xem mục [1] và [ghi chú]'), false);
});

test('removing tags keeps the words, and text without tags is left alone', () => {
  assert.equal(stripTags('[vui] Xin chào [nghỉ] các bạn'), 'Xin chào các bạn');
  assert.equal(stripTags('Hai  dấu cách [1]'), 'Hai  dấu cách [1]');
  assert.equal(stripTags('[sad]'), '');
  // Spacing away from the tags is not touched.
  assert.equal(stripTags('a  b [vui] [nghỉ] c, [sad] .\n[calm] d  e'), 'a  b c,.\nd  e');
});

test('Google is sent SSML with the text escaped, and is priced on it', () => {
  const ssml = toSsml('A & <b> [sad] buồn [pause] [laugh] thôi');
  assert.equal(
    ssml,
    '<speak>A &amp; &lt;b&gt; <prosody rate="85%" pitch="-1.5st" volume="-2dB">buồn</prosody> ' +
      '<break time="500ms"/> <prosody rate="85%" pitch="-1.5st" volume="-2dB">thôi</prosody></speak>',
  );
  assert.equal(billedText('google', '[sad] hi'), toSsml('[sad] hi'));
  assert.equal(billedText('google', 'hi'), 'hi');
  assert.equal(billedText('fpt', '[sad] hi'), 'hi');
  assert.equal(billedText('gemini', '[sad] hi'), '[sad] hi');
});

test('a device voice without tags is made as before', () => {
  assert.deepEqual(deviceSegments('Xin chào. Tạm biệt.', 1.5), [
    {
      text: 'Xin chào. Tạm biệt.',
      speed: 1.5,
      pitch: 0,
      volume: 1,
      variation: 1,
      pause: 0.2,
      silence: 0,
    },
  ]);
});

test('a device voice imitates moods and pauses', () => {
  const [lead, excited, whisper, ...rest] = deviceSegments(
    '[pause] [excited] Wow [long pause] [sigh] [whisper] shh',
    2,
  );
  assert.equal(rest.length, 0);
  assert.deepEqual([lead!.text, lead!.silence], ['', 0.5]);
  assert.equal(excited!.speed, 2 * MOODS.excited.speed);
  assert.deepEqual([excited!.pitch, excited!.silence], [2, 1.2]);
  assert.deepEqual([whisper!.volume, whisper!.text], [0.4, 'shh']);
});

test('auto tag marks changes of mood and only inserts', () => {
  const source =
    'Xin chào các bạn. Hôm nay tôi rất vui! Nhưng tôi buồn vì phải chia tay... Vui lòng chờ. Giá 3.5 triệu!';
  const { text, added } = autoTag(source);
  assert.equal(
    text,
    'Xin chào các bạn. [vui] Hôm nay tôi rất vui! [buồn] Nhưng tôi buồn vì phải chia tay... [nghỉ] ' +
      '[bình thường] Vui lòng chờ. [hào hứng] Giá 3.5 triệu!',
  );
  assert.equal(added, 5);
  assert.equal(stripTags(text), source);

  assert.equal(
    autoTag('Warning: keep out.\nI am not happy.').text,
    '[serious] Warning: keep out.\n[sad] I am not happy.',
  );
  assert.deepEqual(autoTag('Một câu bình thường.'), { text: 'Một câu bình thường.', added: 0 });
});

test('Gemini gets one directed piece per mood', () => {
  assert.deepEqual(geminiContent('Hello', 1), [{ type: 'text', text: 'Hello' }]);
  assert.deepEqual(geminiContent('[sad] [sigh] I know. [pause] Really. [happy] [laugh] Yes!', 0.7), [
    {
      type: 'text',
      text: '<sigh> I know. <short pause> Really.',
      annotations: [{ type: 'speech_metadata', style: 'sad and subdued, very slow pace' }],
    },
    {
      type: 'text',
      text: '<laugh> Yes!',
      annotations: [{ type: 'speech_metadata', style: 'happy, warm and smiling, very slow pace' }],
    },
  ]);
});
