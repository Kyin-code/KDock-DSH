#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <windows.h>

int main(int argc, char **argv) {
    int w = 64, h = 48;
    for (int i = 1; i < argc - 1; i++) {
        if (strcmp(argv[i], "-vf") == 0) {
            const char *vf = argv[i + 1];
            const char *p = strstr(vf, "scale=");
            if (p) sscanf(p + 6, "%d:%d", &w, &h);
        }
    }
    if (w <= 0 || h <= 0) { fprintf(stderr, "fake ffmpeg: bad size\n"); return 2; }
    unsigned char *frame = (unsigned char *)malloc((size_t)w * h * 4);
    if (!frame) return 3;
    int qw = w / 2, qh = h / 2;
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            unsigned char *px = frame + ((size_t)y * w + x) * 4;
            int left = x < qw, top = y < qh;
            if (top && left) { px[0] = 0; px[1] = 0; px[2] = 255; }        /* red */
            else if (top) { px[0] = 0; px[1] = 200; px[2] = 0; }           /* green */
            else if (left) { px[0] = 255; px[1] = 0; px[2] = 0; }          /* blue */
            else { px[0] = 230; px[1] = 230; px[2] = 230; }                /* white */
            px[3] = 255;
        }
    }
    fprintf(stderr, "fake ffmpeg: %dx%d rawvideo\n", w, h);
    for (;;) {
        if (fwrite(frame, 1, (size_t)w * h * 4, stdout) != (size_t)w * h * 4) break;
        fflush(stdout);
        Sleep(40);
    }
    free(frame);
    return 0;
}
