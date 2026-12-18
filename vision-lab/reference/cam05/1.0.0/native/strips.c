#include <math.h>
/* Same-polarity flanks for each sampled Lab strip. No full-size temporary arrays. */
__declspec(dllexport) void strip(const float *pixels,int rows,int width,int first,int count,
                                const int *radii,int nr,float *strength,float *chosen) {
    for(int row=0; row<rows; row++) {
        for(int i=0;i<count;i++) {
            const float *mid=pixels+3*(row*width+first+i);
            float best=0, size=0;
            for(int j=0;j<nr;j++) {
                int r=radii[j];
                const float *l=mid-3*r,*h=mid+3*r;
                float dot=0, gap=0;
                for(int c=0;c<3;c++){
                    dot+=(mid[c]-l[c])*(mid[c]-h[c]);
                    gap+=(l[c]-h[c])*(l[c]-h[c]);
                }
                float power=(sqrtf(fmaxf(0,dot))-.42f*sqrtf(gap))/(float)(1+.027*r);
                if(power>best){best=power;size=(float)r;}
            }
            strength[row*count+i]=best;
            chosen[row*count+i]=size;
        }
    }
}
