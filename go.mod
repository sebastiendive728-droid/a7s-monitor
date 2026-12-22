module a7smonitor

go 1.27.5

require (
	github.com/ebitengine/purego v0.9.0
	golang.org/x/crypto v0.0.0-00010101000000-000000000000
)

require golang.org/x/sys v0.28.0 // indirect

replace golang.org/x/crypto => github.com/golang/crypto v0.31.0

replace golang.org/x/sys => github.com/golang/sys v0.28.0

replace golang.org/x/term => github.com/golang/term v0.27.0

replace golang.org/x/text => github.com/golang/text v0.21.0

replace golang.org/x/net => github.com/golang/net v0.33.0

replace golang.org/x/tools => github.com/golang/tools v0.28.0
