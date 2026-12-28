"""Builds the demo reel. Paths come from the author's own machine."""

OUTPUT = "/Users/apageoflove/dev/reel/out/final.mp4"
CACHE = "/home/apageoflove/.cache/reel"
# The same Windows path in its three spellings: backslashes escaped inside a string literal, a raw
# string with single backslashes, and forward slashes.
WINDOWS_CACHE = "C:\\Users\\apageoflove\\AppData\\Local\\reel"
WINDOWS_RAW = r"C:\Users\apageoflove\AppData\Local\reel"
WINDOWS_FORWARD = "C:/Users/apageoflove/AppData/Local/reel"


def output_path():
    return OUTPUT
