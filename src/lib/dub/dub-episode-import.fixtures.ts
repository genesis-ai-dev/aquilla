// Small excerpts of The Chosen 207 as Come and See delivered it: the subtitle
// file (TheChosen_207_en_SingleSpeaker_v2.vtt), the dubbing cue file
// (207_audio_timestamps.vtt, a speaker on every cue) and the subtitle
// character sheet (207_subs_split_camera.xlsx, here as CSV). The opening
// scene, and the moment at 10:45 where the two sheets disagree: the subtitle
// sheet says ROMAN OFFICER #1, the cue file ROMAN SOLDIER #1.

export const SUBTITLES_207_VTT = `WEBVTT

1-1
00:00:37.329 --> 00:00:37.635
Yes?

1-2
00:00:37.635 --> 00:00:39.164
I'm here to see Quintus.

2
00:00:39.248 --> 00:00:41.124
That's Praetor Quintus,

3
00:00:41.208 --> 00:00:43.710
and you may only request an
audience via formal...

4
00:00:45.170 --> 00:00:46.088
application.

5
00:00:46.171 --> 00:00:48.715
Did you deface and remove a public
notice?

6
00:00:50.300 --> 00:00:51.593
How about now?

7
00:01:01.103 --> 00:01:04.064
Atticus Aemilius Pulcher?

178-1
00:10:40.933 --> 00:10:43.156
If he broke Jewish law, then we
must know.

178-2
00:10:43.156 --> 00:10:43.352
We?

179
00:10:45.437 --> 00:10:47.773
What do you know of the Order of
the Zealots?

180
00:10:48.482 --> 00:10:50.484
The Fourth Philosophy? l don't
understand.
`

export const HEARD_207_VTT = `WEBVTT

6
00:00:37.417 --> 00:00:37.833
<v SCRIBE ROMAN MAN>Yes?

7
00:00:37.917 --> 00:00:38.750
<v ATTICUS>I'm here to see Quintus.

8
00:00:39.375 --> 00:00:40.708
<v SCRIBE ROMAN MAN>That's  Praetor Quintus.

9
00:00:41.250 --> 00:00:43.500
<v SCRIBE ROMAN MAN>And you may only request an audience via formal--

10
00:00:45.375 --> 00:00:48.458
<v SCRIBE ROMAN MAN>--application. Did you deface and remove a public notice?

11
00:00:50.500 --> 00:00:51.083
<v ATTICUS>How 'bout now?

192
00:10:35.333 --> 00:10:36.958
<v ROMAN SOLDIER #3>Is there anything else you'd like to report?

193
00:10:37.000 --> 00:10:42.208
<v SHMUEL>With all respect officer, I must know the nature of the charges. If he broke Jewish law, then we must know.

194
00:10:42.125 --> 00:10:42.625
<v ROMAN OFFICER #1>We?

195
00:10:45.042 --> 00:10:46.667
<v ROMAN SOLDIER #1>What do you know of the Order of the Zealots?

196
00:10:48.000 --> 00:10:48.833
<v SHMUEL>The Fourth Philosophy?
`

export const SHEET_207_CSV = `ID,Source,endTime,startTime,timeStamp,Character Label,Camera
1,Yes?,00:00:37.635,00:00:37.329,00:00:37.329 --> 00:00:37.635,SCRIBE ROMAN MAN   (ON),ON
2,I'm here to see Quintus.,00:00:39.164,00:00:37.635,00:00:37.635 --> 00:00:39.164,ATTICUS   (Off),Off
3,"That's Praetor Quintus,",00:00:41.124,00:00:39.248,00:00:39.248 --> 00:00:41.124,SCRIBE ROMAN MAN   (ON),ON
4,and you may only request an audience via formal...,00:00:43.710,00:00:41.208,00:00:41.208 --> 00:00:43.710,SCRIBE ROMAN MAN   (ON),ON
5,application.,00:00:46.088,00:00:45.170,00:00:45.170 --> 00:00:46.088,SCRIBE ROMAN MAN   (Off),Off
6,Did you deface and remove a public notice?,00:00:48.715,00:00:46.171,00:00:46.171 --> 00:00:48.715,SCRIBE ROMAN MAN   (Off),Off
7,How about now?,00:00:51.593,00:00:50.300,00:00:50.300 --> 00:00:51.593,ATTICUS   (ON),ON
8,Atticus Aemilius Pulcher?,00:01:04.064,00:01:01.103,00:01:01.103 --> 00:01:04.064,QUINTUS   (Off),Off
203,"If he broke Jewish law, then we must know.",00:10:43.156,00:10:40.933,00:10:40.933 --> 00:10:43.156,SHMUEL   (Group),Group
204,We?,00:10:43.352,00:10:43.156,00:10:43.156 --> 00:10:43.352,ROMAN OFFICER #1   (Group),Group
205,What do you know of the Order of the Zealots?,00:10:47.773,00:10:45.437,00:10:45.437 --> 00:10:47.773,ROMAN OFFICER #1   (Group),Group
206,The Fourth Philosophy? l don't understand.,00:10:50.484,00:10:48.482,00:10:48.482 --> 00:10:50.484,SHMUEL   (Group),Group
`

// A made-up miniature episode in the shape of The Chosen 101 and 306: no
// speaker tags anywhere; the subtitles split finer than the heard lines; a
// subtitle sheet keyed to the subtitle lines by time, and (101 only) a Dub
// sheet keyed to the heard lines, carrying their words, its own line numbers
// and a camera. The heard lines' clock runs a touch late, as a 24 fps cue file
// does against 23.976 fps subtitles.

export const SUBTITLES_900_VTT = `WEBVTT

1
00:00:10.000 --> 00:00:11.500
Where are you going?

2
00:00:11.600 --> 00:00:13.000
To the market,

3
00:00:13.100 --> 00:00:14.500
before the rain.

4
00:00:20.000 --> 00:00:21.000
Wait for me!

5
00:00:21.100 --> 00:00:22.500
Hurry, then.
`

export const HEARD_900_VTT = `WEBVTT

10
00:00:10.010 --> 00:00:11.510
Where are you going?

11
00:00:11.712 --> 00:00:14.514
To the market, before the rain.

12
00:00:20.120 --> 00:00:21.020
Wait for me!

14
00:00:21.321 --> 00:00:22.522
Hurry, then.
`

export const SUB_SHEET_900_CSV = `ID,Source,startTime,Character Label,Camera
1,Where are you going?,00:00:10.000,NAOMI.   (ON),ON
2,"To the market,",00:00:11.600,TOBIAS.   (Off),Off
3,before the rain.,00:00:13.100,TOBIAS.   (Off),Off
4,Wait for me!,00:00:20.000,NAOMI.   (ON),ON
5,"Hurry, then.",00:00:21.100,TOBIAS.   (ON),ON
`

export const CUE_SHEET_900_CSV = `Line #,startTime,Character,Translation,Camera
10,00:00:10.010,NAOMI   (ON),Where are you going?,ON
11,00:00:11.712,TOBIAS   (Off),"To the market, before the rain.",Off
12,00:00:20.120,NAOMI   (ON),Wait for me!,ON
14,00:00:21.321,INNKEEPER   (Group),"Hurry, then.",Group
`
