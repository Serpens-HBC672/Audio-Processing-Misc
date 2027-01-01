//! Cover V2 generates takes. The choice of hand constraints is independent.
use std::path::PathBuf;

#[derive(clap::Args, serde::Serialize, Default, PartialEq)]
pub struct Cover {
    /// V2 generation profile. Default: legacy. Fidelity requires vocal review.
    #[arg(long, value_parser=["legacy","fidelity"], conflicts_with="compare_styles")]
    pub style: Option<String>,
    /// Internal, opt-in lyric review configuration from the preset selector.
    #[arg(long, hide=true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lyrics_config: Option<String>,
    /// Additional instrument checks on a fidelity run.
    #[arg(long, value_delimiter=',', value_parser=["yourmt3","transkun"])]
    pub verify_with: Vec<String>,
    /// Share analysis across multiple V2 takes in separate subdirectories.
    #[arg(long, value_delimiter=',', value_parser=["legacy","fidelity"])]
    pub compare_styles: Vec<String>,
    #[arg(long)]
    reuse_analysis: Option<PathBuf>,
    #[arg(long, allow_negative_numbers=true)]
    source_cfg: Option<f64>,
    #[arg(long, allow_negative_numbers=true)]
    temperature: Option<f64>,
    #[arg(long, allow_negative_numbers=true)]
    top_p: Option<f64>,
    #[arg(long)]
    seed: Option<u32>,
    #[arg(long, allow_negative_numbers=true)]
    dynamics: Option<f64>,
    #[arg(long, allow_negative_numbers=true)]
    density: Option<f64>,
    #[arg(long, allow_negative_numbers=true)]
    fill: Option<f64>,
    #[arg(long, allow_negative_numbers=true)]
    above: Option<f64>,
    #[arg(long, allow_negative_numbers=true)]
    span: Option<f64>,
}

impl Cover {
    pub fn request(&self, review: bool) -> anyhow::Result<String> {
        anyhow::ensure!([self.source_cfg, self.temperature, self.top_p, self.dynamics, self.density, self.fill, self.above, self.span]
            .into_iter().flatten().all(f64::is_finite), "Non-finite profile parameter");
        let mut options = serde_json::to_value(self)?;
        options["review"] = review.into();
        Ok(options.to_string())
    }
}
