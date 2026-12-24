# Grab Shortcut

X → Share → Grab → video saved to Photos. No account, server or browser involved: it asks `api.vxtwitter.com` for the post's media, then downloads the MP4 from `video.twimg.com`.

- `build.py` generates `grab.unsigned.shortcut`.
- `test_shortcut.py` checks its logic (`--live <post URL>` uses the real services). It does not emulate iOS.

## Sign it

iOS only imports shortcuts signed through Apple. Use one of:

**A Mac signed in to iCloud**

```sh
shortcuts sign --mode anyone --input grab.unsigned.shortcut --output grab.shortcut
```

**RoutineHub HubSign**, a third-party service that needs your own API key. This uploads the shortcut to RoutineHub.

```sh
curl -f https://routinehub.co/api/v1/sign-shortcut -F shortcut_name=Grab -F "api_key=$ROUTINEHUB_KEY" \
  -F shortcut_file=@grab.unsigned.shortcut -o grab.shortcut
```

Send `grab.shortcut` to the iPhone (AirDrop, LocalSend, Files) and open it to import.

## Or build it by hand

This shorter version covers the normal flow. In Shortcuts tap **+**, name it `Grab`, open **ⓘ** and turn on **Show in Share Sheet**. Set the input types to **URLs** and **Text**, and **If there's no input** to **Get Clipboard**. Then add:

1. **Match Text**: pattern `(?<=/status/)\d+` in **Shortcut Input**.
2. **If** *Matches* **does not have any value** → **Show Alert** "No X post link found." → **Stop This Shortcut** → **End If**.
3. **Get Item from List**: **First Item** from *Matches*.
4. **Get Contents of URL**: `https://api.vxtwitter.com/Twitter/status/` followed by the *Item from List* variable.
5. **Get Dictionary Value**: **Value** for `mediaURLs` in *Contents of URL*.
6. **Match Text**: pattern `https://video\.twimg\.com/\S+` in *Dictionary Value*.
7. **If** *Matches* (step 6) **does not have any value** → **Show Alert** "No downloadable video. The post may be private or deleted." → **Stop This Shortcut** → **End If**.
8. **Choose from List**: *Matches* (step 6). It asks which video each time; for posts with a single video, use **Get Item from List → First Item** instead.
9. **Get Contents of URL**: the result of step 8.
10. **Save to Photo Album**: *Contents of URL* (step 9).
11. **Show Notification**: "Video saved to Photos."

The generated version also honours `/video/N` links and asks only when a post has several videos.

## First run

iOS asks to allow connections to `api.vxtwitter.com` and `video.twimg.com`, and to add to Photos. Choose **Always Allow**. If Grab is missing from X's share sheet, use X's **Share via…**, scroll down, tap **Edit Actions** and add it.

## GIF

Shortcuts has a native **Make GIF** action that accepts video. To save a GIF instead, insert it between steps 9 and 10 and set **Seconds Per Photo** to about `0.1`. It is untested here: expect large files and possible memory failures on long clips when run from the share sheet.

## Show it on the website

Put the signed file at `public/grab.shortcut` (or create your own iCloud link from the Shortcuts app), then build with `VITE_XGRAB_SHORTCUT_URL=/grab.shortcut`. The install section stays out of the page until that is set.
