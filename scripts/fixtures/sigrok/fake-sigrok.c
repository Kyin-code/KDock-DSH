#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int is_arg(const char *a, const char *b) { return strcmp(a, b) == 0; }

int main(int argc, char **argv) {
    int scan = 0, show = 0;
    const char *device = NULL, *out = NULL, *chans = NULL, *samples = NULL;
    for (int i = 1; i < argc; i++) {
        if (is_arg(argv[i], "--scan")) scan = 1;
        else if (is_arg(argv[i], "--show")) show = 1;
        else if (is_arg(argv[i], "-d")) device = i + 1 < argc ? argv[++i] : NULL;
        else if (is_arg(argv[i], "-C")) chans = i + 1 < argc ? argv[++i] : NULL;
        else if (is_arg(argv[i], "--samples")) samples = i + 1 < argc ? argv[++i] : NULL;
        else if (is_arg(argv[i], "-o")) out = i + 1 < argc ? argv[++i] : NULL;
    }
    if (scan) {
        printf("The following devices were found:\n");
        printf("fake:dev0 - Fake Logic 8 with 8 channels: D0 D1 D2 D3 D4 D5 D6 D7\n");
        fprintf(stderr, "sr: fake device is ready\n");
        return 0;
    }
    if (show) {
        printf("fake:dev0 - Fake Logic 8 with 8 channels: D0 D1 D2 D3 D4 D5 D6 D7\n");
        printf("samplerates supported:\n");
        printf("  1 MHz\n  10 MHz\n  100 kHz\n");
        printf("total channels: 8\n");
        return 0;
    }
    if (!device || !out) {
        fprintf(stderr, "fake-sigrok: missing device or output\n");
        return 2;
    }
    long n = samples ? atol(samples) : 1000;
    if (n <= 0) n = 1000;
    FILE *f = fopen(out, "wb");
    if (!f) { fprintf(stderr, "fake-sigrok: cannot open output\n"); return 3; }
    for (long i = 0; i < n; i++) fputc((int)(i & 0xff), f);
    fclose(f);
    printf("fake capture: %ld samples on %s\n", n, chans ? chans : "D0");
    fprintf(stderr, "sr: fake capture done\n");
    return 0;
}
