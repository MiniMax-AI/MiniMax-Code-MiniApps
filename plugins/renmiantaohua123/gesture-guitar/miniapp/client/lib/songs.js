// 曲目数据。
// 音符用简谱数字表示：1=Do 2=Re 3=Mi 4=Fa 5=Sol 6=La 7=Si，
// 与左手音阶档位一一对应（简谱数字减 1 即档位 0..6）。
// 每个音符写成 [简谱, 拍数]，歌词与音符按顺序一一对应。

export const SONGS = [
  {
    id: 'twinkle',
    title: '小星星',
    subtitle: '一闪一闪亮晶晶',
    bpm: 92,
    phrases: [
      {
        notes: [[1, 1], [1, 1], [5, 1], [5, 1], [6, 1], [6, 1], [5, 2], [4, 1], [4, 1], [3, 1], [3, 1], [2, 1], [2, 1], [1, 2]],
        lyrics: '一闪一闪亮晶晶满天都是小星星'.split('')
      },
      {
        notes: [[5, 1], [5, 1], [4, 1], [4, 1], [3, 1], [3, 1], [2, 2], [5, 1], [5, 1], [4, 1], [4, 1], [3, 1], [3, 1], [2, 2]],
        lyrics: '挂在天上放光明好像许多小眼睛'.split('')
      },
      {
        notes: [[1, 1], [1, 1], [5, 1], [5, 1], [6, 1], [6, 1], [5, 2], [4, 1], [4, 1], [3, 1], [3, 1], [2, 1], [2, 1], [1, 2]],
        lyrics: '一闪一闪亮晶晶满天都是小星星'.split('')
      },
      {
        notes: [[1, 1], [1, 1], [5, 1], [5, 1], [6, 1], [6, 1], [5, 2], [4, 1], [4, 1], [3, 1], [3, 1], [2, 1], [2, 1], [1, 2]],
        lyrics: '一闪一闪亮晶晶满天都是小星星'.split('')
      }
    ]
  },
  {
    id: 'twotigers',
    title: '两只老虎',
    subtitle: '两只老虎 跑得快',
    bpm: 104,
    phrases: [
      { notes: [[1, 1], [2, 1], [3, 1], [1, 1]], lyrics: '两只老虎'.split('') },
      { notes: [[1, 1], [2, 1], [3, 1], [1, 1]], lyrics: '两只老虎'.split('') },
      { notes: [[3, 1], [4, 1], [5, 2]], lyrics: '跑得快'.split('') },
      { notes: [[3, 1], [4, 1], [5, 2]], lyrics: '跑得快'.split('') },
      { notes: [[5, 1], [6, 1], [5, 1], [4, 1], [3, 1], [1, 1]], lyrics: '一只没有耳朵'.split('') },
      { notes: [[5, 1], [6, 1], [5, 1], [4, 1], [3, 1], [1, 1]], lyrics: '一只没有尾巴'.split('') },
      { notes: [[1, 1], [5, 1], [1, 2]], lyrics: '真奇怪'.split('') },
      { notes: [[1, 1], [5, 1], [1, 2]], lyrics: '真奇怪'.split('') }
    ]
  }
];

// 把曲目摊平成带绝对拍号与秒数的音符表
export function flattenSong(song, bpmOverride) {
  const bpm = bpmOverride || song.bpm;
  const notes = [];
  let beat = 0;
  for (let p = 0; p < song.phrases.length; p++) {
    const ph = song.phrases[p];
    for (let i = 0; i < ph.notes.length; i++) {
      const [jianpu, dur] = ph.notes[i];
      notes.push({
        index: notes.length,
        phrase: p,
        pos: i,               // 在本乐句里的序号
        deg: jianpu - 1,        // 0..6 → Do..Si
        jianpu,
        startBeat: beat,
        durBeats: dur,
        lyric: ph.lyrics[i] || '',
        time: (beat * 60) / bpm,
        dur: (dur * 60) / bpm
      });
      beat += dur;
    }
  }
  return { notes, totalBeats: beat, totalSeconds: (beat * 60) / bpm, bpm };
}
