// Package web holds the game's static assets (HTML, CSS, JS), embedded so the
// server binary is self-contained. It lives here rather than in server/
// because go:embed cannot reach outside its own package directory.
package web

import "embed"

//go:embed *.html *.css *.js
var FS embed.FS
