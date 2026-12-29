// Route only the user's own direct request, never a page or model response.
export function designRequest(text: string) {
  const request = text.trim();
  if (/^\/style\s+/i.test(request)) return request.replace(/^\/style\s+/i, '');
  if (/\b(how|why|explain|example|tutorial|translate|write|generate|css|javascript|html|don't|do not)\b/i.test(request)) return;
  const command = /(?:^|[,.!]\s*|\b(?:please|can you|could you|would you|let's)\s+)(change|make|turn|hide|remove|enlarge|shrink|recolor|resize|darken|lighten|set|increase|decrease|customize)\b/i.exec(request);
  if (!command) return;
  const rest = request.slice(command.index + command[0].length);
  if (!/\b(buttons?|sidebar|header|footer|nav(?:igation)?|banner|background|font|paragraphs?|headings?|links?|page|website|site|toolbar|menu|text|title|logo|layout)\b/i.test(rest)) return;
  if (/^(hide|enlarge|shrink|recolor|resize|darken|lighten|customize)$/i.test(command[1])
    || /\b(background|colou?r|font|size|width|spacing|padding|margin|larger|smaller|bigger|wider|bold|dark|light|red|green|blue|black|white|purple|orange|yellow|pink|gray|grey|sidebar|banner|header|footer)\b|#[\da-f]{6}/i.test(rest)) return request;
}
