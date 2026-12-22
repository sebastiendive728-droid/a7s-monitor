//go:build !darwin

package main

import "errors"

const usbSupported = false

func openUSB(string) (transport, error) { return nil, errors.New("USB control works on the Mac only") }
func listUSB() []found                  { return nil }
func mainLoop(quit chan struct{})       { <-quit }
func runPair(string) string             { return "none" }
