// Package web holds the interface shared by the Mac and iPhone apps.
package web

import "embed"

//go:embed web
var Files embed.FS
